import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { presignPut } from "../src/lib/r2-presign.ts";

const credentials = {
  accountId: "acct",
  bucket: "bucket",
  accessKeyId: "key",
  secretAccessKey: "secret",
};

test("a presigned PUT signs if-none-match as a create-only write", async () => {
  const put = await Effect.runPromise(
    presignPut(credentials, "sites/nap/versions/v/index.html", {
      contentType: "text/html; charset=utf-8",
      contentLength: 18,
      expiresInSeconds: 3600,
    }),
  );
  const signed = new URL(put.url);
  const signedHeaders = signed.searchParams.get("X-Amz-SignedHeaders").split(";");
  assert.deepEqual(signedHeaders, ["content-length", "content-type", "host", "if-none-match"]);
  assert.deepEqual(put.headers, {
    "content-type": "text/html; charset=utf-8",
    "if-none-match": "*",
  });
  // Every signed header except the ones the HTTP client sets (host, content-length) is returned.
  for (const name of signedHeaders) {
    if (name === "host" || name === "content-length") continue;
    assert.ok(name in put.headers, `the client is told to send the signed ${name}`);
  }
});

test("publish.mjs treats a 412 PUT as already uploaded and commits", async () => {
  const script = new URL("../src/content/publish.mjs", import.meta.url).pathname;
  let putHeaders = null;
  let committed = 0;
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const origin = `http://127.0.0.1:${server.address().port}`;
    response.setHeader("content-type", "application/json");
    if (request.url === "/_nap/api/uploads") {
      const body = JSON.parse(text);
      response.statusCode = 201;
      response.end(
        JSON.stringify({
          uploadId: "u",
          id: body.name || "random",
          files: [
            {
              path: "index.html",
              size: 11,
              method: "PUT",
              url: `${origin}/put/index.html`,
              headers: {
                "content-type": "text/html; charset=utf-8",
                "if-none-match": "*",
              },
            },
          ],
          nextPage: null,
          commitUrl: `${origin}/_nap/api/uploads/u/commit`,
        }),
      );
      return;
    }
    if (request.url === "/put/index.html") {
      putHeaders = request.headers;
      response.statusCode = 412;
      response.end("<Error><Code>PreconditionFailed</Code></Error>");
      return;
    }
    if (request.url === "/_nap/api/uploads/u/commit") {
      committed++;
      response.end(
        JSON.stringify({ created: true, access: "private", id: "x", url: `${origin}/x` }),
      );
      return;
    }
    response.statusCode = 404;
    response.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = await mkdtemp(join(tmpdir(), "nap-publish-test-"));
  try {
    await writeFile(join(dir, "index.html"), "<h1>hi</h1>");
    await new Promise((resolve, reject) =>
      execFile(
        process.execPath,
        [script, dir],
        {
          env: {
            ...process.env,
            NAP_URL: `http://127.0.0.1:${server.address().port}`,
            NAP_TOKEN: "test-token",
          },
        },
        (error, stdout, stderr) => (error ? reject(new Error(stderr || stdout)) : resolve()),
      ),
    );
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
  assert.equal(putHeaders["if-none-match"], "*");
  assert.equal(committed, 1);
});
