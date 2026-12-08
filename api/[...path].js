import { createClient } from '@supabase/supabase-js';
import Busboy from 'busboy';
import crypto from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { waitUntil } from '@vercel/functions';
const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.SUPABASE_ANON_KEY;
const encKey = Buffer.from(process.env.DATA_ENCRYPTION_KEY || '', 'hex');
if (!url || !serviceKey || !anonKey || encKey.length !== 32) {
  throw new Error('Missing Supabase configuration or DATA_ENCRYPTION_KEY (64 hex chars).');
}
const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const authClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const BUCKET = 'private-customer-documents';
const FIELDS = ['customer_name','phone','zalo_phone','home_address','job','facebook_link','mother_name','father_name','parent_phone','device_type','device_color','storage','imei','serial_number','device_price','seller_store','debt_amount','installment_months'];
const DOCS = ['cccd_front','cccd_back','portrait'];
const MAX_FILE = 1024 * 1024;
function ipHash(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const ip = String(forwarded || req.socket?.remoteAddress || 'unknown')
    .split(',')[0]
    .trim();

  return crypto
    .createHmac('sha256', process.env.IP_HASH_SALT)
    .update(ip)
    .digest('hex');
}
const encrypt = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  const body = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
};
const decrypt = (value) => {
  if (!value) return '';
  const b = Buffer.from(value, 'base64'), decipher = crypto.createDecipheriv('aes-256-gcm', encKey, b.subarray(0,12));
  decipher.setAuthTag(b.subarray(12,28));
  return Buffer.concat([decipher.update(b.subarray(28)), decipher.final()]).toString('utf8');
};
function json(res, status, data) { res.status(status).setHeader('Content-Type','application/json; charset=utf-8'); res.setHeader('Cache-Control','no-store'); res.end(JSON.stringify(data)); }
function readJson(req) { return new Promise((resolve,reject)=>{let s='';req.on('data',c=>{s+=c;if(s.length>64*1024)reject(new Error('Yêu cầu quá lớn.'));});req.on('end',()=>{try{resolve(JSON.parse(s||'{}'));}catch{reject(new Error('JSON không hợp lệ.'));}});req.on('error',reject);}); }
function parseMultipart(req) { return new Promise((resolve,reject)=>{
  const fields={}, files={}; let failed=false;
  const bb=Busboy({headers:req.headers, limits:{files:3,fileSize:MAX_FILE,fields:32,fieldSize:4096}});
  bb.on('field',(name,val)=>{fields[name]=val;});
  bb.on('file',(name,stream,info)=>{const chunks=[];let size=0;stream.on('data',c=>{size+=c.length;chunks.push(c);});stream.on('limit',()=>{failed=true;});stream.on('end',()=>{files[name]={buffer:Buffer.concat(chunks),filename:info.filename,mime:info.mimeType,size};});});
  bb.on('filesLimit',()=>{failed=true;}); bb.on('error',reject);
  bb.on('close',()=>failed?reject(new Error('Ảnh quá lớn hoặc số lượng ảnh không hợp lệ. Mỗi ảnh tối đa 1 MB.')):resolve({fields,files}));
  req.pipe(bb);
 }); }
async function requireAdmin(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;

  const { data: { user }, error } = await authClient.auth.getUser(token);
  if (error || !user) return null;

  const { data: admin, error: adminErr } = await db
    .from('admin_users')
    .select('user_id,email')
    .eq('user_id', user.id)
    .maybeSingle();

  if (adminErr || !admin) {
    console.error('Kiểm tra quyền quản trị thất bại:', adminErr?.message || 'Không tìm thấy tài khoản');
    return null;
  }

  return { user, admin };
}
export const config = { api: { bodyParser: false, responseLimit: '5mb' } };
export default async function handler(req,res) {
  const pathname = new URL(req.url, `https://${req.headers.host || 'localhost'}`).pathname;
const route = pathname.replace(/^\/api(?=\/|$)/, '') || '/';
  try {
    if (req.method === 'OPTIONS') { res.status(204).end(); return; }
    if (route === '/applications' && req.method === 'POST') {
      const {fields,files}=await parseMultipart(req);
    
      for (const k of ['customer_name','phone','home_address','device_type']) if (!String(fields[k]||'').trim()) return json(res,400,{error:'Vui lòng điền đủ thông tin bắt buộc.'});
      if (String(fields.customer_name).trim().length<2 || String(fields.phone).trim().length<9 || String(fields.phone).length>18 || String(fields.device_type).length>150) return json(res,400,{error:'Thông tin khách hàng hoặc thiết bị chưa hợp lệ.'});
      for (const k of DOCS) if (!files[k]?.buffer?.length) return json(res,400,{error:'Vui lòng tải đủ 3 ảnh giấy tờ.'});
      const accepted=[];
      for (const k of DOCS) {
        const detected=await fileTypeFromBuffer(files[k].buffer);
        if (!detected || !['image/jpeg','image/png','image/webp'].includes(detected.mime)) return json(res,400,{error:'Ảnh phải là JPG, PNG hoặc WebP hợp lệ.'});
        accepted.push({kind:k,buffer:files[k].buffer,mime:detected.mime});
      }
      const {data:allowed,error:limitErr}=await db.rpc('consume_submission_slot',{p_ip_hash:ipHash(req)});
      if (limitErr) throw limitErr;
      if (!allowed) return json(res,429,{error:'Bạn đã gửi quá nhiều hồ sơ trong thời gian ngắn. Vui lòng thử lại sau.'});
      const id=crypto.randomUUID(), row={id,consent_at:new Date().toISOString()};
      for (const k of FIELDS) row[k+'_enc']=encrypt(fields[k]||'');
      const {error:insertErr}=await db.from('applications').insert(row);
      if (insertErr) throw insertErr;
     
const stored = accepted.map(doc => {
  const ext = doc.mime === 'image/png'
    ? 'png'
    : doc.mime === 'image/webp'
      ? 'webp'
      : 'jpg';

  return {
    application_id: id,
    kind: doc.kind,
    storage_path: `${id}/${doc.kind}.${ext}`,
    mime_type: doc.mime
  };
});

try {
  const uploadResults = await Promise.allSettled(
    accepted.map(async (doc, index) => {
      const { error } = await db.storage
        .from(BUCKET)
        .upload(stored[index].storage_path, doc.buffer, {
          contentType: doc.mime,
          upsert: false
        });

      if (error) throw error;
    })
  );

  const failedUpload = uploadResults.find(
    result => result.status === 'rejected'
  );

  if (failedUpload) throw failedUpload.reason;

  const { error: docErr } = await db
    .from('documents')
    .insert(stored);

  if (docErr) throw docErr;

} catch (uploadError) {
  await db.storage
    .from(BUCKET)
    .remove(stored.map(item => item.storage_path));

  await db.from('applications').delete().eq('id', id);

  throw uploadError;
}

      // Gửi đầy đủ hồ sơ và ảnh về Telegram
      const telegramTask = (async () => {
  try {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
        const chatId = process.env.TELEGRAM_CHAT_ID;

        if (botToken && chatId) {
          const value = (key) => fields[key] || 'Chưa cung cấp';

// Tính tiền góp hàng tháng theo công thức Thế Anh Apple
const debtAmount = Number(
  String(value('debt_amount') || '').replace(/\D/g, '')
) || 0;

const installmentMonths = Number(
  value('installment_months')
) || 0;

let monthlyPayment = 0;

if (debtAmount > 0 && installmentMonths >= 1 && installmentMonths <= 9) {
  const rawMonthly =
    ((debtAmount / 1000 * 2.5 * 30 * installmentMonths) + debtAmount)
    / installmentMonths;

  // Làm tròn lên bội số 5.000đ
  monthlyPayment = Math.ceil(rawMonthly / 5000) * 5000;
}

const monthlyPaymentText = monthlyPayment > 0
  ? monthlyPayment.toLocaleString('vi-VN') + ' đ'
  : 'Chưa có';

         
const message = [
  '📥 HỒ SƠ TRẢ GÓP MỚI',
  '',
  `🆔 Mã hồ sơ: ${id}`,
  '',
  '👤 THÔNG TIN KHÁCH HÀNG',
  `1. Tên khách: ${value('customer_name')}`,
  `2. SĐT: ${value('phone')}`,
  `3. SĐT Zalo: ${value('zalo_phone')}`,
  `4. Địa chỉ nhà: ${value('home_address')}`,
  `5. Công việc: ${value('job')}`,
  `6. Link Facebook: ${value('facebook_link')}`,
  '',
  '👨‍👩‍👧 THÔNG TIN NGƯỜI THÂN',
  `7. Tên mẹ: ${value('mother_name')}`,
  `8. Tên bố: ${value('father_name')}`,
  `9. SĐT mẹ hoặc bố: ${value('parent_phone')}`,
  '',
  '📱 THÔNG TIN THIẾT BỊ',
  `10. Loại máy: ${value('device_type')}`,
  `11. Màu: ${value('device_color')}`,
  `12. Dung lượng: ${value('storage')}`,
  `13. IMEI: ${value('imei')}`,
  `14. Số sê-ri: ${value('serial_number')}`,
  `15. Giá máy: ${Math.round(Number(String(value('device_price')).replace(/\D/g, '')) / 1000)}`,
  `16. Tên cửa hàng bán: ${value('seller_store')}`,
  '',
  '💳 THÔNG TIN TRẢ GÓP (ĐƠN VỊ: NGHÌN ĐỒNG)',
  `17. Số tiền nợ: ${Math.round(debtAmount / 1000)}`,
  `18. Số tháng góp: ${value('installment_months')}`,
  `19. Tiền góp hàng tháng: ${Math.round(monthlyPayment / 1000)}`,
  '',
  '✅ Hồ sơ đã được lưu trên hệ thống.'
].join('\n');

          // Gửi nội dung hồ sơ
          const msgResponse = await fetch(
            `https://api.telegram.org/bot${botToken}/sendMessage`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: message
              })
            }
          );

          const msgResult = await msgResponse.json();

          if (!msgResult.ok) {
            console.error('Telegram gửi nội dung thất bại:', msgResult);
          }

          // Gửi từng ảnh hồ sơ
          const docNames = {
            cccd_front: 'CCCD MẶT TRƯỚC',
            cccd_back: 'CCCD MẶT SAU',
            portrait: 'ẢNH CHÂN DUNG'
          };

          for (const doc of accepted) {
            const ext = doc.mime === 'image/png'
              ? 'png'
              : doc.mime === 'image/webp'
                ? 'webp'
                : 'jpg';

            const form = new FormData();
            form.append('chat_id', chatId);
            form.append(
              'photo',
              new Blob([doc.buffer], { type: doc.mime }),
              `${doc.kind}.${ext}`
            );
            form.append('caption', docNames[doc.kind] || doc.kind);

            const photoResponse = await fetch(
              `https://api.telegram.org/bot${botToken}/sendPhoto`,
              {
                method: 'POST',
                body: form
              }
            );

            const photoResult = await photoResponse.json();

            if (!photoResult.ok) {
              console.error(
                'Telegram gửi ảnh thất bại:',
                doc.kind,
                photoResult
              );
            }
          }
        }
        } catch (telegramError) {
    console.error('Lỗi gửi Telegram:', telegramError);
  }
})();

waitUntil(telegramTask);


      return json(res,201,{
        id,
        message:'Đã tiếp nhận hồ sơ. Cửa hàng sẽ liên hệ xác nhận.'
      }); 
    }
    if (route === '/admin/refresh' && req.method === 'POST') {
      const {refresh_token}=await readJson(req);
      if(!refresh_token) return json(res,401,{error:'Phiên đăng nhập đã hết hạn.'});
      const {data,error}=await authClient.auth.refreshSession({refresh_token:String(refresh_token)});
      if(error || !data?.user || !data?.session) return json(res,401,{error:'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'});
      const {data:admin,error:adminErr}=await db.from('admin_users').select('email').eq('user_id',data.user.id).maybeSingle();
      if(adminErr || !admin) return json(res,403,{error:'Tài khoản không có quyền quản trị.'});
      return json(res,200,{access_token:data.session.access_token,refresh_token:data.session.refresh_token,expires_at:data.session.expires_at,user:{email:admin.email||data.user.email}});
    }
    if (route === '/admin/login' && req.method === 'POST') {
      const {email,password}=await readJson(req);
      const {data,error}=await authClient.auth.signInWithPassword({email:String(email||'').trim().toLowerCase(),password:String(password||'')});
      if (error || !data?.user) return json(res,401,{error:'Email hoặc mật khẩu không đúng.'});
      const { data: admin, error: adminErr } = await db
  .from('admin_users')
  .select('user_id,email')
  .eq('user_id', data.user.id)
  .maybeSingle();

console.log('ADMIN CHECK:', {
  authUserId: data.user.id,
  admin,
  error: adminErr?.message,
  code: adminErr?.code
});

if (adminErr || !admin) {
  await authClient.auth.signOut({ scope: 'local' });
  return json(res, 403, {
    error: adminErr
      ? 'Lỗi kiểm tra quyền quản trị: ' + adminErr.message
      : 'Không tìm thấy tài khoản trong danh sách quản trị.'
  });
}
      if (adminErr || !admin) { await authClient.auth.signOut({scope:'local'}); return json(res,403,{error:'Tài khoản chưa được cấp quyền quản trị.'}); }
      return json(res,200,{access_token:data.session.access_token,refresh_token:data.session.refresh_token,expires_at:data.session.expires_at,user:{email:admin.email||data.user.email}});
    }
    if (route.startsWith('/admin/')) {
      const auth=await requireAdmin(req);
      if (!auth) return json(res,401,{error:'Phiên đăng nhập hết hạn hoặc không có quyền quản trị.'});
      if (route === '/admin/me' && req.method === 'GET') return json(res,200,{email:auth.admin.email||auth.user.email});
      if (route === '/admin/logout' && req.method === 'POST') return json(res,200,{ok:true});
      if (route === '/admin/applications' && req.method === 'GET') {
        const {data:rows,error}=await db.from('applications').select('*').order('created_at',{ascending:false}).limit(500);
        if(error) throw error;
        const {data:docs,error:docErr}=await db.from('documents').select('application_id,kind,storage_path');
        if(docErr) throw docErr;
        const result=await Promise.all(rows.map(async a=>{
          const items=docs.filter(d=>d.application_id===a.id), signed={};
          for(const d of items){const {data:s,error:e}=await db.storage.from(BUCKET).createSignedUrl(d.storage_path,300); if(!e&&s?.signedUrl)signed[d.kind]=s.signedUrl;}
          const out={id:a.id,status:a.status,createdAt:a.created_at,documents:signed};
          for(const k of FIELDS) out[k]=decrypt(a[k+'_enc']);
          return out;
        }));
        return json(res,200,result);
      }
      const statusMatch=route.match(/^\/admin\/applications\/([0-9a-f-]+)\/status$/i);
      if(statusMatch && req.method==='PATCH'){
        const {status}=await readJson(req); if(!['pending','approved','rejected'].includes(status))return json(res,400,{error:'Trạng thái không hợp lệ.'});
        const {error}=await db.from('applications').update({status,updated_at:new Date().toISOString()}).eq('id',statusMatch[1]); if(error)throw error;
        await db.from('audit_log').insert({admin_id:auth.user.id,action:`status:${status}`,application_id:statusMatch[1]});
        return json(res,200,{ok:true});
      }
      
      const editMatch=route.match(/^\/admin\/applications\/([0-9a-f-]+)$/i);
      if(editMatch && req.method==='PATCH'){
        const {fields}=await readJson(req);

        if(!fields || typeof fields!=='object' || Array.isArray(fields)){
          return json(res,400,{error:'Dữ liệu chỉnh sửa không hợp lệ.'});
        }

        for(const k of ['customer_name','phone','home_address','device_type']){
          if(!String(fields[k]||'').trim()){
            return json(res,400,{error:'Vui lòng điền đủ thông tin bắt buộc.'});
          }
        }

        if(
          String(fields.customer_name).trim().length<2 ||
          String(fields.phone).trim().length<9 ||
          String(fields.phone).length>18 ||
          String(fields.device_type).length>150
        ){
          return json(res,400,{error:'Thông tin khách hàng hoặc thiết bị chưa hợp lệ.'});
        }

        const row={updated_at:new Date().toISOString()};

        for(const k of FIELDS){
          if(fields[k]===undefined){
            return json(res,400,{error:`Thiếu thông tin: ${k}`});
          }
          row[k+'_enc']=encrypt(fields[k]);
        }

        const {data:updated,error:updateErr}=await db
          .from('applications')
          .update(row)
          .eq('id',editMatch[1])
          .select('id')
          .maybeSingle();

        if(updateErr) throw updateErr;
        if(!updated) return json(res,404,{error:'Không tìm thấy hồ sơ.'});

        await db.from('audit_log').insert({
          admin_id:auth.user.id,
          action:'edit',
          application_id:editMatch[1]
        });

        return json(res,200,{ok:true});
      }

      const deleteMatch=route.match(/^\/admin\/applications\/([0-9a-f-]+)$/i);
      if(deleteMatch && req.method==='DELETE'){
        const id=deleteMatch[1], {data:docs,error}=await db.from('documents').select('storage_path').eq('application_id',id); if(error)throw error;
        if(docs?.length) await db.storage.from(BUCKET).remove(docs.map(d=>d.storage_path));
        const {error:delErr}=await db.from('applications').delete().eq('id',id); if(delErr)throw delErr;
        await db.from('audit_log').insert({admin_id:auth.user.id,action:'delete',application_id:id});
        return json(res,200,{ok:true});
      }
    }
    return json(res,404,{error:'Không tìm thấy chức năng.'});
  } catch(e) {
    console.error('API error:',e?.message||e);
    return json(res,500,{error:'Máy chủ gặp lỗi. Vui lòng thử lại sau.'});
  }
}
