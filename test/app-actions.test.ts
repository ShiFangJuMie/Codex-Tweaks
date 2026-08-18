import assert from "node:assert/strict";
import test from "node:test";
import {
  buildScrollToTurnExpression,
  CodexAppActions,
  type CdpEvaluationSession,
} from "../src/host/app-actions.ts";

class FakeEvaluationSession implements CdpEvaluationSession {
  readonly calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  readonly #evaluation: unknown;

  constructor(evaluation: unknown) {
    this.#evaluation = evaluation;
  }

  async send<TResult = unknown>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<TResult> {
    this.calls.push({ method, params });
    return this.#evaluation as TResult;
  }
}

test("App Actions navigation discovers the versioned RPC chunk and runs the native action", async () => {
  const session = new FakeEvaluationSession({ result: { value: { handled: true } } });
  const appActions = new CodexAppActions(session);

  const result = await appActions.scrollToConversationTurn("previous");

  assert.deepEqual(result, { handled: true });
  assert.equal(session.calls[0]?.method, "Runtime.evaluate");
  const expression = String(session.calls[0]?.params?.expression);
  assert.match(expression, /rpc-\[A-Za-z0-9_-\]/);
  assert.match(expression, /windows\.timeline\.scroll_to_turn/);
  assert.match(expression, /direction: "previous"/);
  assert.doesNotMatch(expression, /rpc-CWOaspba|register-app-actions-DuIY2vIO/);
});

test("App Actions navigation reports an unsupported host without throwing", async () => {
  const session = new FakeEvaluationSession({
    result: { value: { handled: false, reason: "App Actions unavailable" } },
  });

  const result = await new CodexAppActions(session).scrollToConversationTurn("next");

  assert.deepEqual(result, { handled: false, reason: "App Actions unavailable" });
});

test("App Actions expression only accepts the supported direction union", () => {
  assert.match(buildScrollToTurnExpression("next"), /direction: "next"/);
});
