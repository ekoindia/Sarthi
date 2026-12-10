# File storage — local disk (Factory local-storage pack)

Store uploaded files on local disk under `data/uploads/` — no S3, no account. Keep it
safe: generate the stored filename yourself (never trust the client's), enforce a size
limit, and reject path traversal on retrieval.

```ts
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
const UPLOAD_DIR = path.join(process.cwd(), 'data', 'uploads')
export function saveUpload(originalName: string, buf: Buffer): string {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
  const ext = path.extname(originalName).slice(0, 10).replace(/[^.\w]/g, '')
  const id = randomUUID() + ext
  fs.writeFileSync(path.join(UPLOAD_DIR, id), buf)
  return id                      // store this id in the DB; never the raw path
}
export function readUpload(id: string): Buffer {
  const safe = path.basename(id)                 // strip any path components
  const abs = path.join(UPLOAD_DIR, safe)
  if (!abs.startsWith(UPLOAD_DIR)) throw new Error('bad path')
  return fs.readFileSync(abs)
}
```
Add an upload endpoint (multipart, with a size cap) and a retrieval endpoint that
serves by id through `readUpload`. Store only the returned id in the database.
