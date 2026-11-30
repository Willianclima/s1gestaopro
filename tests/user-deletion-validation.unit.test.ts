import assert from "node:assert/strict";
import {
  isBlockingServiceOrderStatus,
  partitionClientServiceOrders,
  buildUserDeletionBlockedMessage,
  checkUserDeletionIntegrity,
} from "../src/utils/userDeletionValidation.ts";
import {
  fetchPostgresServiceOrders,
  deletePostgresServiceOrder,
  ApiRequestError,
} from "../src/services/postgresService.ts";

async function run() {
  // 1. Blocking vs non-blocking statuses
  assert.equal(isBlockingServiceOrderStatus("aberto"), true);
  assert.equal(isBlockingServiceOrderStatus("em_progresso"), true);
  assert.equal(isBlockingServiceOrderStatus("aguardando"), true);
  assert.equal(isBlockingServiceOrderStatus(""), true);
  assert.equal(isBlockingServiceOrderStatus(null), true);

  assert.equal(isBlockingServiceOrderStatus("concluido"), false);
  assert.equal(isBlockingServiceOrderStatus("Concluído"), false);
  assert.equal(isBlockingServiceOrderStatus("cancelado"), false);
  assert.equal(isBlockingServiceOrderStatus(" CANCELADO "), false);
  assert.equal(isBlockingServiceOrderStatus("encerrado"), false);
  assert.equal(isBlockingServiceOrderStatus("finalizado"), false);

  // 2. Partitioning orders with only closed/cancelled items does not block user deletion
  const closedOnly = partitionClientServiceOrders([
    { id: "os-1", status: "concluido" },
    { id: "os-2", status: "cancelado" },
  ]);
  assert.equal(closedOnly.activeOrders.length, 0);
  assert.equal(closedOnly.inactiveOrders.length, 2);

  // 3. Mixed orders only count active/open ones as blocking
  const mixed = partitionClientServiceOrders([
    { id: "os-1", status: "concluido" },
    { id: "os-2", status: "aberto" },
    { id: "os-3", status: "cancelado" },
    { id: "os-4", status: "em_progresso" },
  ]);
  assert.deepEqual(
    mixed.activeOrders.map((o) => o.id),
    ["os-2", "os-4"]
  );
  assert.deepEqual(
    mixed.inactiveOrders.map((o) => o.id),
    ["os-1", "os-3"]
  );

  // 4. Empty order list allows deletion
  const empty = partitionClientServiceOrders([]);
  assert.equal(empty.activeOrders.length, 0);
  assert.equal(empty.inactiveOrders.length, 0);

  // 5. Blocked message keeps test & user-facing contract intact
  const msg = buildUserDeletionBlockedMessage("Maria Silva", 2);
  assert.equal(msg.includes("ordem(ns) de serviço vinculada"), true);
  assert.equal(msg.includes("em aberto ou em andamento"), true);
  assert.equal(msg.includes("Maria Silva"), true);

  // 5b. checkUserDeletionIntegrity blocks only when pending orders belong to the target user
  const sampleOrders = [
    { id: "os-10", clientId: "usr-1", status: "concluido" },
    { id: "os-11", clientId: "usr-1", status: "aberto" },
    { id: "os-12", clientId: "usr-2", status: "concluido" },
    { id: "os-13", clientId: "usr-2", status: "cancelado" },
  ];
  const usr1Check = checkUserDeletionIntegrity("usr-1", "João", sampleOrders);
  assert.equal(usr1Check.canDelete, false);
  assert.equal(usr1Check.activeOrders.length, 1);
  assert.equal(usr1Check.inactiveOrders.length, 1);
  assert.ok(usr1Check.blockedMessage?.includes("João"));

  const usr2Check = checkUserDeletionIntegrity("usr-2", "Carla", sampleOrders);
  assert.equal(usr2Check.canDelete, true);
  assert.equal(usr2Check.activeOrders.length, 0);
  assert.equal(usr2Check.inactiveOrders.length, 2);
  assert.equal(usr2Check.blockedMessage, null);

  // 6. Client PostgreSQL order sync & delete helpers surface ApiRequestError cleanly
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    const fetchedEmpty = await fetchPostgresServiceOrders();
    assert.deepEqual(fetchedEmpty, []);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(String(input), "/api/postgres/service-orders/req-1001");
      assert.equal(init?.method, "DELETE");
      return new Response(JSON.stringify({ error: "Ordem de serviço não encontrada" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    await assert.rejects(
      deletePostgresServiceOrder("req-1001"),
      (err: unknown) => err instanceof ApiRequestError && err.status === 404
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log("User deletion validation unit tests passed.");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
