// Minimal Cloudflare R2 S3-compatible client (SigV4, no dependencies).
//
// Bucket-scoped Object Read & Write tokens only work with the S3 API,
// not the Cloudflare REST API, so announcement MP3 uploads are signed
// here. Credentials come from add-on options (access key ID + secret
// access key for the single bucket).

import { createHash, createHmac } from "node:crypto";

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

export class R2Client {
  constructor({ accountId, accessKeyId, secretAccessKey, bucket }) {
    this.host = `${accountId}.r2.cloudflarestorage.com`;
    this.accessKeyId = accessKeyId;
    this.secretAccessKey = secretAccessKey;
    this.bucket = bucket;
  }

  async request(method, key, { body = null, query = "", contentType } = {}) {
    const path = key
      ? `/${this.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`
      : `/${this.bucket}`;
    const payload = body ?? Buffer.alloc(0);
    const payloadHash = sha256Hex(payload);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const dateStamp = amzDate.slice(0, 8);
    const headers = {
      host: this.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    if (contentType) headers["content-type"] = contentType;
    const signedHeaders = Object.keys(headers).sort().join(";");
    const canonicalHeaders =
      Object.keys(headers)
        .sort()
        .map((k) => `${k}:${headers[k]}\n`)
        .join("");
    const canonicalRequest = [
      method,
      path,
      query,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");
    const scope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join("\n");
    let signingKey = hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    signingKey = hmac(signingKey, "auto");
    signingKey = hmac(signingKey, "s3");
    signingKey = hmac(signingKey, "aws4_request");
    const signature = createHmac("sha256", signingKey)
      .update(stringToSign)
      .digest("hex");
    const authorization =
      `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const url = `https://${this.host}${path}${query ? `?${query}` : ""}`;
    const response = await fetch(url, {
      method,
      headers: { ...headers, authorization },
      body: body ?? undefined,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`R2 ${method} ${key ?? ""} -> ${response.status}: ${text.slice(0, 300)}`);
    }
    return text;
  }

  async putObject(key, data, contentType = "audio/mpeg") {
    await this.request("PUT", key, { body: data, contentType });
  }

  // Presigned GET URL (SigV4 query-string auth). Lets the bucket stay
  // private: Echo fetches the MP3 with no credentials, and the URL
  // expires after expiresSec seconds.
  presignGet(key, expiresSec = 600) {
    const path = `/${this.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const dateStamp = amzDate.slice(0, 8);
    const scope = `${dateStamp}/auto/s3/aws4_request`;
    const params = new URLSearchParams({
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": `${this.accessKeyId}/${scope}`,
      "X-Amz-Date": amzDate,
      "X-Amz-Expires": String(expiresSec),
      "X-Amz-SignedHeaders": "host",
    });
    const canonicalQuery = [...params.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    const canonicalRequest = [
      "GET",
      path,
      canonicalQuery,
      `host:${this.host}\n`,
      "host",
      "UNSIGNED-PAYLOAD",
    ].join("\n");
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join("\n");
    let signingKey = hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    signingKey = hmac(signingKey, "auto");
    signingKey = hmac(signingKey, "s3");
    signingKey = hmac(signingKey, "aws4_request");
    const signature = createHmac("sha256", signingKey)
      .update(stringToSign)
      .digest("hex");
    return `https://${this.host}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }

  async deleteObject(key) {
    await this.request("DELETE", key);
  }

  async listObjects(prefix) {
    const query = `list-type=2&prefix=${encodeURIComponent(prefix)}`;
    const xml = await this.request("GET", null, { query });
    const objects = [];
    for (const match of xml.matchAll(
      /<Contents>[\s\S]*?<Key>([^<]+)<\/Key>[\s\S]*?<LastModified>([^<]+)<\/LastModified>[\s\S]*?<\/Contents>/g,
    )) {
      objects.push({ key: match[1], lastModified: new Date(match[2]) });
    }
    return objects;
  }

  // Delete objects under prefix older than maxAgeDays. Best-effort:
  // returns the number deleted, never throws.
  async cleanupOld(prefix, maxAgeDays) {
    try {
      const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
      const objects = await this.listObjects(prefix);
      let deleted = 0;
      for (const obj of objects) {
        if (obj.lastModified.getTime() < cutoff) {
          await this.deleteObject(obj.key);
          deleted += 1;
        }
      }
      return deleted;
    } catch (err) {
      console.error(`r2 cleanup failed: ${err.message}`);
      return 0;
    }
  }
}
