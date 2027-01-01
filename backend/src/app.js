const express = require('express');
const cors = require('cors');
const { HttpError } = require('./lib/errors');
const apiRoutes = require('./routes/api');
const portalRoutes = require('./routes/portal');

const badText = (v) => (typeof v === 'string' ? v.length > 5000 || /[\0\p{Surrogate}]/u.test(v)
  : !!v && typeof v === 'object' && Object.entries(v).some((e) => e.some(badText)));

function createApp() {
  const app = express();
  // Render terminates TLS in front of us; trust one hop so req.ip (login limiter) is the client IP.
  if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

  // Enable CORS for frontend requests
  app.use(
    cors({
      origin: (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((o) => o.trim()),
      credentials: true,
    })
  );

  app.use(express.json());
  // Text the database can't store (null bytes, half an emoji), or longer than an Excel cell holds, is refused everywhere.
  app.use((req, res, next) => next(badText(req.body) || badText(req.query) ? new HttpError(400, 'Some text is too long or has a character that cannot be saved') : undefined));

  // Health check endpoint for Render monitoring
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date() });
  });

  // API Routes
  // Portal first: apiRoutes' owner-only middleware would 403 PAYERs
  app.use('/api/portal', portalRoutes);
  app.use('/api', apiRoutes);

  // 404 Handler
  app.use((req, res) => {
    res.status(404).json({ error: 'Endpoint not found' });
  });

  // Error Handler
  app.use((err, req, res, next) => {
    // Our own HttpErrors carry deliberate messages (e.g. 503 'SMS gateway is not configured'); other 5xx stay masked.
    if (err.status && (err.status < 500 || err instanceof HttpError)) return res.status(err.status).json({ error: err.message });
    if (err.code === 'P2025') return res.status(404).json({ error: 'Not found' });
    // two requests that wait for each other: the database stops one and rolls it back
    const deadlock = err.code === 'P2034' || /40P01|deadlock detected/.test(`${err.meta?.code} ${err.message}`);
    if (err.code === 'P2003' || deadlock) return res.status(409).json({ error: 'This was changed or deleted at the same moment. Refresh the page and try again.' });
    if (err.code === 'P2002') return res.status(409).json({ error: 'Already exists' });
    if (err.name === 'PrismaClientValidationError') return res.status(400).json({ error: 'Invalid input' }); // wrong type in a field
    console.error('Unhandled server error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}

module.exports = { createApp };
