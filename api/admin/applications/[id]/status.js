import mainHandler, { config } from '../../../[...path].js';

export { config };

export default async function handler(req, res) {
  return mainHandler(req, res);
}
