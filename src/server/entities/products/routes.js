'use strict';

// HTTP wiring for docs/specs/api-contract.md §3 (Products/Activities) and the shared §6
// bulk-upload mechanics, scoped to this entity's batches.
//
// Framework-agnostic by design: `router` only needs .get/.post/.patch/.delete(path, fn),
// which any Express-compatible router provides — this module never `require('express')`
// itself, so it has zero npm dependency and is exercisable in tests with a tiny fake
// router. `req`/`res` are assumed Express-shaped (req.query/params/body, res.status().json()).
//
// Two upstream contracts this module assumes but does not implement (owned by other
// tracks): `req.auth = { role, businessId, userId }` set by an auth/session middleware
// (api-contract §0.2), and `req.file = { originalname, buffer }` set by a multipart
// middleware (e.g. multer) ahead of the bulk-upload route.

const service = require('./service');
const { ApiError } = require('./errors');

function sendError(res, err) {
  if (err instanceof ApiError) {
    res.status(err.status).json(err.toBody());
    return;
  }
  // eslint-disable-next-line no-console
  console.error('[entities/products] unexpected error', err);
  res.status(500).json({ error: { code: 'internal_error', message: 'Unexpected server error' } });
}

// Wraps a handler so a thrown ApiError (or async rejection) becomes the right HTTP
// response instead of crashing the process / needing try/catch in every route.
function handle(getDb, fn) {
  return (req, res) =>
    Promise.resolve()
      .then(() => fn(getDb(), req, res))
      .catch((err) => sendError(res, err));
}

function registerProductRoutes(router, { getDb }) {
  router.get(
    '/products-activities',
    handle(getDb, (db, req, res) => {
      res.status(200).json(service.listProducts(db, req.auth, req.query || {}));
    })
  );

  router.get(
    '/products-activities/by-ref/:external_ref',
    handle(getDb, (db, req, res) => {
      const businessId = req.query && req.query.business_id;
      res
        .status(200)
        .json(service.getProductByRef(db, req.auth, businessId, req.params.external_ref));
    })
  );

  router.get(
    '/products-activities/:id',
    handle(getDb, (db, req, res) => {
      res.status(200).json(service.getProduct(db, req.auth, req.params.id));
    })
  );

  router.post(
    '/products-activities',
    handle(getDb, (db, req, res) => {
      const idempotencyKey = req.get ? req.get('Idempotency-Key') : req.headers && req.headers['idempotency-key'];
      const created = service.createProduct(db, req.auth, req.body, { idempotencyKey });
      res.status(201).json(created);
    })
  );

  router.patch(
    '/products-activities/:id',
    handle(getDb, (db, req, res) => {
      res.status(200).json(service.updateProduct(db, req.auth, req.params.id, req.body));
    })
  );

  router.delete(
    '/products-activities/:id',
    handle(getDb, (db, req, res) => {
      res.status(200).json(service.deleteProduct(db, req.auth, req.params.id));
    })
  );

  router.post(
    '/products-activities/bulk-upload',
    handle(getDb, (db, req, res) => {
      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: { code: 'bad_request', message: "multipart 'file' field is required" } });
        return;
      }
      const idempotencyKey = req.get ? req.get('Idempotency-Key') : req.headers && req.headers['idempotency-key'];
      const businessIdField = (req.body && req.body.business_id) || undefined;
      const result = service.startBulkUpload(
        db,
        req.auth,
        { file: { filename: req.file.originalname, buffer: req.file.buffer }, fileName: req.file.originalname, businessIdField },
        { idempotencyKey }
      );
      res.status(202).set('Location', `/api/v1/imports/${result.import_batch.id}`).json(result);
    })
  );

  router.get(
    '/imports/:batchId',
    handle(getDb, (db, req, res) => {
      res.status(200).json(service.getImportBatch(db, req.auth, req.params.batchId));
    })
  );

  router.get(
    '/imports/:batchId/rows',
    handle(getDb, (db, req, res) => {
      res.status(200).json(service.listImportBatchRows(db, req.auth, req.params.batchId, req.query || {}));
    })
  );

  router.post(
    '/imports/:batchId/commit',
    handle(getDb, (db, req, res) => {
      const result = service.commitImportBatch(db, req.auth, req.params.batchId, req.body || {});
      res.status(202).json({ job: { type: 'import_commit', status: 'succeeded', result } });
    })
  );

  router.delete(
    '/imports/:batchId',
    handle(getDb, (db, req, res) => {
      service.discardImportBatch(db, req.auth, req.params.batchId);
      res.status(204).end();
    })
  );
}

module.exports = { registerProductRoutes };
