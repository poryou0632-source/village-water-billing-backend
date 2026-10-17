// src/middleware/errorHandler.js
// Centralized error handler — every controller calls next(err) into here.

export function errorHandler(err, req, res, next) {
  console.error('[API ERROR]', err);
  const status = err.status || 500;
  res.status(status).json({
    message: err.sqlMessage || err.message || 'Internal server error.'
  });
}

export function notFoundHandler(req, res) {
  res.status(404).json({ message: `Route ${req.method} ${req.originalUrl} not found.` });
}
