import { handleApi } from '../server.js';

// Preserve the request stream for the signed Paystack webhook handler.
export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  const url = new URL(req.url || '/', 'http://asfx.vercel');
  return handleApi(req, res, url);
}
