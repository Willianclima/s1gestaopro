import assert from "node:assert/strict";
import { app } from "../server.ts";

async function post(baseUrl: string, body: unknown) {
  return fetch(`${baseUrl}/api/auth/admin/claim-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function run() {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAdminPassword = process.env.ADMIN_PASSWORD;
  const originalSetupSecret = process.env.ADMIN_INITIAL_SETUP_SECRET;
  process.env.NODE_ENV = "test";
  delete process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_INITIAL_SETUP_SECRET;

  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const missingSecret = await post(baseUrl, {
      document: "36911121884",
      password: "unit-test-only-password",
    });
    assert.equal(missingSecret.status, 503, "bootstrap precisa falhar fechado sem segredo temporário");

    process.env.ADMIN_INITIAL_SETUP_SECRET = "unit-test-setup-secret-01234567890123456789";
    const wrongSecret = await post(baseUrl, {
      document: "36911121884",
      setupSecret: "wrong-test-secret",
      password: "unit-test-only-password",
    });
    assert.equal(wrongSecret.status, 401, "segredo temporário incorreto precisa ser recusado antes de consultar o banco");

    const invalidCpf = await post(baseUrl, {
      document: "11111111111",
      setupSecret: process.env.ADMIN_INITIAL_SETUP_SECRET,
      password: "unit-test-only-password",
    });
    assert.equal(invalidCpf.status, 403, "CPF inválido precisa ser recusado antes de consultar o banco");

    console.log("Admin password bootstrap unit tests passed.");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalAdminPassword === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = originalAdminPassword;
    if (originalSetupSecret === undefined) delete process.env.ADMIN_INITIAL_SETUP_SECRET;
    else process.env.ADMIN_INITIAL_SETUP_SECRET = originalSetupSecret;
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
