// Stands between the pods and the storage of the tests (S3Mock), which accepts everybody. It checks the signature of
// every call like S3 does, refuses what that access key may not do, writes down every call, and can fail one on request.
// The pods may do only what pod.yaml gives them, so a right that is missing there fails here and not first in production.
//
//   GET  /__calls        [{key, op, bucket, name, query, status}]
//   POST /__fail         {op, times, when: "before" | "after", name}   answer 500, without or with doing the work
//                        {op, times, when: "slow", milliseconds, name}  do the work, but only after this time
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, request as ask } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 9000;
const STORAGE = { host: '127.0.0.1', port: 9090 };
const FORMER = 'briefcase-former', PRESENT = 'briefcase-present', PLAIN = 'briefcase-plain', CUSTOMER = 'customer-files';
// Who may use which bucket. The pods get nothing in the former one, not even reading.
const RIGHTS = { host: [FORMER], pods: [PRESENT, PLAIN], customer: [CUSTOMER] };
// What the pods may do there: what every app gets for its own bucket, and what pod.yaml names besides, under `aws`.
const PODS_MAY = new Set(['s3:ListBucket', 's3:ListBucketMultipartUploads', 's3:GetObject', 's3:PutObject', 's3:DeleteObject', 's3:AbortMultipartUpload', 's3:ListMultipartUploadParts',
  ...[...readFileSync(new URL('../../pod.yaml', import.meta.url), 'utf8').matchAll(/^\s+- "(s3:\w+)"/gm)].map(([, right]) => right)]);
// A signature for another region than the bucket's is refused, as S3 does. The service's own tests use several.
const REGIONS = process.env.REGIONS === 'strict' ? { [FORMER]: ['us-east-1'], [PRESENT]: ['ap-south-1', 'eu-west-1'], [PLAIN]: ['ap-south-1'] } : {};
const SECRETS = { host: 'host-secret', pods: 'pods-secret', customer: 'customer-secret' };

// S3 keeps the SHA-256 that came with a file and tells it on request. S3Mock does so only for uploads in parts.
const sums = new Map();
const SUM = 'x-amz-checksum-sha256';

const calls = [];
let failures = [];

function operation(method, query, headers) {
  const has = (name) => query.has(name);
  if (method === 'PUT') {
    const copy = 'x-amz-copy-source' in headers;
    if (has('partNumber')) return copy ? 'UploadPartCopy' : 'UploadPart';
    return copy ? 'CopyObject' : 'PutObject';
  }
  if (method === 'POST') return has('uploads') ? 'CreateMultipartUpload' : has('delete') ? 'DeleteObjects' : 'CompleteMultipartUpload';
  if (method === 'DELETE') return has('uploadId') ? 'AbortMultipartUpload' : has('versionId') ? 'DeleteObjectVersion' : 'DeleteObject';
  if (method === 'HEAD') return 'HeadObject';
  if (has('uploads')) return 'ListMultipartUploads';
  if (has('uploadId')) return 'ListParts';
  if (has('versions')) return 'ListObjectVersions';
  return has('list-type') ? 'ListObjects' : 'GetObject';
}

/** The rights S3 asks for. To read an exact version is a right of its own, also as the source of a copy. */
function rights(op, query, source) {
  const read = (exact) => (exact ? 's3:GetObjectVersion' : 's3:GetObject');
  if (op === 'GetObject' || op === 'HeadObject') return [read(query.has('versionId'))];
  if (op === 'CopyObject' || op === 'UploadPartCopy') return ['s3:PutObject', read(source.includes('?versionId='))];
  return [{
    DeleteObject: 's3:DeleteObject', DeleteObjects: 's3:DeleteObject', DeleteObjectVersion: 's3:DeleteObjectVersion', AbortMultipartUpload: 's3:AbortMultipartUpload',
    ListParts: 's3:ListMultipartUploadParts', ListMultipartUploads: 's3:ListBucketMultipartUploads', ListObjectVersions: 's3:ListBucketVersions', ListObjects: 's3:ListBucket',
  }[op] ?? 's3:PutObject'];
}

const hmac = (key, text) => createHmac('sha256', key).update(text).digest();

/** The access key and region of a call whose signature is right, and otherwise nothing (AWS Signature Version 4). */
function signer(request) {
  const [path, query = ''] = request.url.split('?');
  const pairs = query.split('&').filter(Boolean).map((pair) => (pair.includes('=') ? pair : `${pair}=`));
  const inLink = new URLSearchParams(query);
  const linked = inLink.has('X-Amz-Signature');
  const shown = (name) => new RegExp(`${name}=([^,\\s]+)`).exec(request.headers.authorization ?? '')?.[1];
  const [key, date, region, service] = ((linked ? inLink.get('X-Amz-Credential') : shown('Credential')) ?? '').split('/');
  const names = ((linked ? inLink.get('X-Amz-SignedHeaders') : shown('SignedHeaders')) ?? '').split(';');
  if (!SECRETS[key]) return [];
  const canonical = [request.method, path, pairs.filter((pair) => !pair.startsWith('X-Amz-Signature=')).sort().join('&'),
    ...names.map((name) => `${name}:${(request.headers[name] ?? '').trim().replace(/ +/g, ' ')}`), '', names.join(';'),
    linked ? 'UNSIGNED-PAYLOAD' : request.headers['x-amz-content-sha256']].join('\n');
  const time = linked ? inLink.get('X-Amz-Date') : request.headers['x-amz-date'];
  const scope = `${date}/${region}/${service}/aws4_request`;
  const text = `AWS4-HMAC-SHA256\n${time}\n${scope}\n${createHash('sha256').update(canonical).digest('hex')}`;
  const secret = [date, region, service, 'aws4_request'].reduce(hmac, `AWS4${SECRETS[key]}`);
  return hmac(secret, text).toString('hex') === (linked ? inLink.get('X-Amz-Signature') : shown('Signature')) ? [key, region] : [];
}

const refusal = (code) => `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`;

createServer(async (request, response) => {
  if (request.url === '/__calls') return response.end(JSON.stringify(calls));
  if (request.url === '/__fail') {
    let text = '';
    for await (const part of request) text += part;
    const wish = JSON.parse(text);
    failures = wish.op ? [...failures, { times: 1, when: 'before', ...wish }] : [];
    return response.end('{}');
  }
  const url = new URL(request.url, 'http://storage');
  const [, bucket, ...rest] = url.pathname.split('/');
  const name = decodeURIComponent(rest.join('/'));
  const [key = 'nobody', region] = signer(request);
  const op = operation(request.method, url.searchParams, request.headers);
  const call = { key, region, op, bucket, name, query: url.search.replace(/X-Amz-[^&]*&?/g, ''), status: 0 };
  calls.push(call);
  const refuse = (status, code) => {
    call.status = status;
    request.resume();
    response.writeHead(status, { 'content-type': 'application/xml', connection: 'close' }).end(request.method === 'HEAD' ? undefined : refusal(code));
  };
  const from = decodeURIComponent(request.headers['x-amz-copy-source'] ?? '').replace(/^\//, '').split('/')[0];
  if (key === 'nobody') return refuse(403, 'SignatureDoesNotMatch');
  if (REGIONS[bucket] && !REGIONS[bucket].includes(region)) return refuse(400, 'AuthorizationHeaderMalformed');
  if (!RIGHTS[key]?.includes(bucket) || (from && !RIGHTS[key].includes(from))) return refuse(403, 'AccessDenied');
  if (key === 'pods' && !rights(op, url.searchParams, request.headers['x-amz-copy-source'] ?? '').every((right) => PODS_MAY.has(right))) return refuse(403, 'AccessDenied');

  const failure = failures.find((f) => f.times > 0 && f.op === op && (!f.name || name.includes(f.name)));
  if (failure) failure.times -= 1;
  if (failure?.when === 'slow') await sleep(failure.milliseconds);
  if (failure?.when === 'before') return refuse(500, 'InternalError');

  const announced = op === 'PutObject' || op === 'UploadPart' ? request.headers[SUM] : undefined;
  const passed = ask({ ...STORAGE, method: request.method, path: request.url, headers: request.headers }, async (answer) => {
    if (failure?.when === 'after') { answer.resume(); return refuse(500, 'InternalError'); }
    call.status = answer.statusCode;
    const version = answer.headers['x-amz-version-id'], here = `${bucket}/${name}@${version ?? ''}`;
    if (answer.statusCode === 200 && op === 'PutObject') {
      if (announced) { sums.set(here, announced); answer.headers[SUM] = announced; } else sums.delete(here);
    }
    if (answer.statusCode === 200 && op === 'ListObjectVersions') {
      // S3 calls this list ListVersionsResult. S3Mock has the wrong name for it, and our client insists on the right one.
      let text = ''; for await (const part of answer) text += part;
      const body = Buffer.from(text.replaceAll('ListBucketResult', 'ListVersionsResult'));
      delete answer.headers['transfer-encoding'];
      return response.writeHead(200, { ...answer.headers, 'content-length': body.length }).end(body);
    }
    if (answer.statusCode === 200 && op === 'CopyObject') {
      sums.delete(here);
      if (request.headers['x-amz-checksum-algorithm'] === 'SHA256') {
        let text = ''; for await (const part of answer) text += part;
        const copy = await fetch(`http://${STORAGE.host}:${STORAGE.port}${url.pathname}${version ? `?versionId=${version}` : ''}`);
        const digest = createHash('sha256'); for await (const chunk of copy.body) digest.update(chunk);
        const sum = digest.digest('base64'); sums.set(here, sum);
        const body = Buffer.from(text.replace('</CopyObjectResult>', `<ChecksumSHA256>${sum}</ChecksumSHA256></CopyObjectResult>`));
        delete answer.headers['transfer-encoding'];
        return response.writeHead(200, { ...answer.headers, 'content-length': body.length }).end(body);
      }
    }
    if (answer.statusCode === 200 && request.headers['x-amz-checksum-mode'] === 'ENABLED' && sums.has(here)) answer.headers[SUM] ??= sums.get(here);
    // S3 always says what a checksum is of. S3Mock leaves it out.
    if (answer.headers[SUM]) answer.headers['x-amz-checksum-type'] ??= answer.headers[SUM].includes('-') ? 'COMPOSITE' : 'FULL_OBJECT';
    response.writeHead(answer.statusCode, answer.headers);
    answer.pipe(response);
  });
  passed.on('error', () => { if (!response.headersSent) refuse(502, 'InternalError'); else response.destroy(); });
  request.on('error', () => passed.destroy());
  response.on('close', () => { if (!response.writableFinished) passed.destroy(); });
  // S3 refuses bytes that are not the announced ones. The last bytes wait until we know that.
  if (!announced) return request.pipe(passed);
  const digest = createHash('sha256');
  let held;
  try {
    for await (const chunk of request) {
      digest.update(chunk);
      if (held && !passed.write(held)) await new Promise((go) => { passed.once('drain', go); passed.once('close', go); });
      held = chunk;
    }
  } catch { passed.destroy(); return; }
  if (digest.digest('base64') !== announced) { passed.removeAllListeners('error'); passed.on('error', () => {}); passed.destroy(); return refuse(400, 'BadDigest'); }
  passed.end(held);
}).listen(PORT, process.env.GUARD_ADDRESS ?? '127.0.0.1');
