import { InputError } from "./request-json.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const bytes = value => encoder.encode(value);
const maxHead = 8192;
const invalid = () => new InputError(400, "multipart");

// The form sends its scalar fields first and a single file last. Read only the
// bounded preamble and a signature sample before reserving a Telegram send.
export async function openUpload(request, { item = true } = {}) {
  const match = /^multipart\/form-data;\s*boundary=(?:"([a-zA-Z0-9'()+_,./:=?-]{1,70})"|([a-zA-Z0-9'()+_,./:=?-]{1,70}))$/iu.exec(request.headers.get("content-type") ?? "");
  if (!match || !request.body) throw invalid();
  const boundary = "--" + (match[1] ?? match[2]);
  const reader = request.body.getReader();
  const prefix = new Uint8Array(maxHead);
  let length = 0, offset = 0, carry, file;
  const fields = {};
  async function more() {
    if (!carry?.length) {
      const part = await reader.read();
      if (part.done) return false;
      carry = part.value;
    }
    const n = Math.min(maxHead - length, carry.length);
    prefix.set(carry.subarray(0,n), length);
    length += n;
    carry = carry.subarray(n);
    return n > 0;
  }
  try {
    let found = false;
    while (!found && await more()) {
      // Latin-1 keeps byte offsets intact even for UTF-8 filenames.
      const head = String.fromCharCode(...prefix.subarray(0,length));
      while (true) {
        const end = head.indexOf("\r\n\r\n",offset);
        if (end < 0) break;
        if (!head.startsWith(boundary + "\r\n",offset)) throw invalid();
        const headers = decoder.decode(prefix.subarray(offset + boundary.length + 2,end));
        const field = /^content-disposition: form-data; name="([^"]+)"(?:; filename="([^"\r\n]+)")?\s*$/imu.exec(headers);
        if (!field) throw invalid();
        const start = end + 4;
        if (field[1] === "file") {
          const type = /^content-type:\s*([^\s;]+)\s*$/imu.exec(headers)?.[1]?.toLowerCase();
          if (!field[2] || !type || (item && !fields.itemId) || !fields.requestId) throw invalid();
          file = { type, name: field[2].split(/[\\/]/u).at(-1).slice(-180) };
          offset = start; found = true; break;
        }
        const next = head.indexOf("\r\n" + boundary,start);
        if (next < 0) break;
        const value = head.slice(start,next);
        const allowed = item ? ["itemId", "requestId"] : ["requestId"];
        if (!allowed.includes(field[1]) || Object.hasOwn(fields, field[1])) throw invalid();
        fields[field[1]] = value;
        offset = next + 2;
      }
    }
    if (!found) throw invalid();
    const prefixData = prefix.subarray(offset,length);
    const footer = bytes("\r\n" + boundary + "--");
    // The sample may end in the form delimiter for tiny files.
    const leading = [prefixData];
    const sample = new Uint8Array(512);
    let sampled = Math.min(prefixData.length, sample.length);
    sample.set(prefixData.subarray(0,sampled));
    while (sampled < sample.length) {
      if (!carry?.length) carry = (await reader.read()).value;
      if (!carry) break;
      const n = Math.min(sample.length-sampled, carry.length);
      const part = carry.subarray(0,n);
      leading.push(part);
      sample.set(part,sampled);
      sampled += n;
      carry = carry.subarray(n);
    }
    const bytesDeclared = Number(request.headers.get("content-length"));
    const estimated = bytesDeclared ? bytesDeclared - offset - footer.length : null;
    return { file, itemId: fields.itemId, requestId: fields.requestId, sample: sample.subarray(0,sampled), estimated,
      cancel: () => reader.cancel().catch(() => {}),
      async prepare(chatId, type, limit) {
        const parts = [];
        for await (const chunk of this.body(chatId, type, "", limit, true)) parts.push(chunk);
        const fileBody = new Blob(parts);
        return caption => this.body(chatId, type, caption, limit, false, fileBody);
      },
      body(chatId, type, caption, limit, raw = false, fileBody) {
        const out = "mgmk-" + crypto.randomUUID();
        const scalar = (name,value) => "--" + out + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + "\r\n";
        const name = file.name.replace(/["\r\n\\]/gu,"_");
        const header = scalar("chat_id", chatId) + (caption ? scalar("caption", caption) : "") + "--" + out
          + '\r\nContent-Disposition: form-data; name="' + type + '"; filename="' + name + '"\r\nContent-Type: ' + file.type + "\r\n\r\n";
        const keep = footer.length + 2;
        let pending = new Uint8Array(0), sent = 0;
        async function* encode() {
          if (!raw) yield bytes(header);
          async function* chunks() {
            yield* leading;
            if (carry?.length) yield carry;
            for (;;) { const part = await reader.read(); if (part.done) return; yield part.value; }
          }
          for await (const chunk of chunks()) {
            const n = pending.length + chunk.length - keep;
            if (n <= 0) {
              const joined = new Uint8Array(pending.length+chunk.length);
              joined.set(pending); joined.set(chunk,pending.length); pending = joined;
              continue;
            }
            sent += n;
            if (sent > limit) throw new InputError(413,"file size");
            if (n < pending.length) {
              yield pending.subarray(0,n);
              const tail = new Uint8Array(keep);
              tail.set(pending.subarray(n)); tail.set(chunk,pending.length-n); pending = tail;
            } else {
              if (pending.length) yield pending;
              const split = n-pending.length;
              if (split) yield chunk.subarray(0,split);
              pending = chunk.subarray(split);
            }
          }
          let end = pending.length;
          if (pending[end-2] === 13 && pending[end-1] === 10) end -= 2;
          const last = end-footer.length;
          if (last < 0 || !footer.every((b,i) => pending[last+i] === b)) throw invalid();
          if (!sent && !last) throw invalid();
          if (sent + last > limit) throw new InputError(413,"file size");
          if (last) yield pending.subarray(0,last);
          if (!raw) yield bytes("\r\n--" + out + "--\r\n");
        }
        if (raw) return encode();
        if (fileBody) return { headers: { "content-type": "multipart/form-data; boundary=" + out },
          body: new Blob([header, fileBody, "\r\n--" + out + "--\r\n"]) };
        const iterator = encode();
        return { headers: { "content-type": "multipart/form-data; boundary=" + out }, body: new ReadableStream({
          async pull(controller) {
            const part = await iterator.next();
            if (part.done) controller.close(); else controller.enqueue(part.value);
          },
          async cancel() { await reader.cancel(); await iterator.return(); },
        }) };
      },
    };
  } catch (error) { void reader.cancel().catch(() => {}); throw error; }
}
