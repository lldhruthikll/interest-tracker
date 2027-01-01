// The app sends a new X-Once key with every new save and repeats the key when it never got the answer. A repeated key
// gets the first answer again instead of a second payment (or a second undo).
// ponytail: kept in memory for an hour, right for one server; needs a table if there are ever two.
const HOUR = 3600e3;
const seen = new Map(); // "userId:key" -> Promise<{ status, body } | null when the first try failed>

async function once(req, res, next) {
  const key = req.method !== 'GET' && req.get('x-once');
  if (!key || key.length > 100) return next();
  const id = `${req.user.id}:${key}`;
  while (seen.has(id)) {
    const first = await seen.get(id);
    if (first) return res.status(first.status).json(first.body);
  }
  let done;
  seen.set(id, new Promise((ok) => { done = ok; }));
  const send = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode < 300) { done({ status: res.statusCode, body }); setTimeout(() => seen.delete(id), HOUR).unref(); }
    else { seen.delete(id); done(null); }
    return send(body);
  };
  return next();
}

module.exports = { once };
