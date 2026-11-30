import assert from "node:assert/strict";
import { requestPasswordRecovery } from "../src/services/passwordRecovery.ts";

async function run() {
  let fetchCalls = 0;
  const neverFetch = (async () => {
    fetchCalls++;
    throw new Error("fetch must not run for an invalid CPF");
  }) as typeof fetch;

  await assert.rejects(
    requestPasswordRecovery("111.111.111-11", neverFetch),
    /CPF composto|dígito verificador|CPF deve possuir/i
  );
  assert.equal(fetchCalls, 0, "CPF inválido precisa ser recusado antes da chamada à API");

  let requestBody: Record<string, unknown> | undefined;
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), "/api/auth/request-activation");
    assert.equal(init?.method, "POST");
    requestBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ success: true, message: "Solicitação registrada." }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const message = await requestPasswordRecovery("456.123.789-55", mockFetch);
  assert.equal(message, "Solicitação registrada.");
  assert.deepEqual(requestBody, { document: "45612378955" });
  assert.equal("password" in (requestBody || {}), false, "senha nunca deve ser enviada no pedido de recuperação");

  console.log("Password recovery unit tests passed.");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
