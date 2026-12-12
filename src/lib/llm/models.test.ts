// Run: node src/lib/llm/models.test.ts
import assert from "node:assert/strict";
import { chatChoice, choiceOf, decode, encode, favoritesOf, isSmall, MAX_FAVORITES, modelsFor, validModel } from "./models.ts";

assert.equal(choiceOf(undefined), null);
assert.equal(choiceOf({ ai_model: { provider: "nope" } }), null);
assert.deepEqual(choiceOf({ ai_model: { provider: "claude", model: "opus" } }), { provider: "claude", model: "opus" });
assert.deepEqual(choiceOf({ ai_model: { provider: "local", model: "" } }), { provider: "local", model: null });

const claude = modelsFor("claude");
assert.equal(validModel(claude, "sonnet"), "sonnet");
assert.equal(validModel(claude, "--dangerously-skip-permissions"), null, "only listed models reach the CLI");
assert.equal(validModel(modelsFor("codex"), "gpt-5"), null, "Codex: default only");
assert.equal(validModel(modelsFor("opencode", ["opencode/big-pickle"]), "opencode/big-pickle"), "opencode/big-pickle");
assert.equal(validModel(modelsFor("opencode", ["opencode/big-pickle"]), "--auto"), null, "opencode: only listed models");
assert.equal(validModel(modelsFor("commandcode", ["meta/muse-ember-1.1:free"]), "meta/muse-ember-1.1:free"), "meta/muse-ember-1.1:free");
assert.equal(validModel(modelsFor("commandcode", ["meta/muse-ember-1.1:free"]), "--yolo"), null, "Command Code: only listed models");
assert.deepEqual(modelsFor("local", ["llama3.1"]), [{ id: "llama3.1", label: "llama3.1" }]);

assert.equal(isSmall("claude", "haiku"), true);
assert.equal(isSmall("claude", "opus"), false);
assert.equal(isSmall("claude", null), false);
assert.equal(isSmall("codex", "gpt-5-mini"), true);
assert.equal(isSmall("gemini", "gemini-2.5-flash"), true);
assert.equal(isSmall("local", "llama3.1"), true);

// A chat panel left open on the paid router can't override a saved switch back to free models.
assert.deepEqual(chatChoice({ provider: "openrouter", model: null }, { provider: "openrouter", model: "openrouter/auto" }), { provider: "openrouter", model: null });
assert.deepEqual(chatChoice({ provider: "openrouter", model: "openrouter/free" }, { provider: "claude", model: "opus" }), { provider: "openrouter", model: "openrouter/free" });
assert.deepEqual(chatChoice(null, { provider: "claude", model: "opus" }), { provider: "claude", model: "opus" }, "nothing saved: the panel's pick");
assert.deepEqual(chatChoice(null, { model: "opus" }), { provider: undefined, model: null }, "no provider: no model either");

for (const c of [{ provider: "claude", model: null }, { provider: "claude", model: "opus" }, { provider: "local", model: "qwen2.5:7b" }] as const) assert.deepEqual(decode(encode(c)), c);

// Starred models
assert.deepEqual(favoritesOf(undefined), []);
assert.deepEqual(favoritesOf({ ai_favorites: "claude:opus" }), [], "not a list");
assert.deepEqual(favoritesOf({ ai_favorites: ["claude:opus", "claude:opus", "nope:x", 7, "commandcode:deepseek/v4:free"] }), ["claude:opus", "commandcode:deepseek/v4:free"]);
assert.equal(favoritesOf({ ai_favorites: Array.from({ length: 50 }, (_, i) => `local:m${i}`) }).length, MAX_FAVORITES);
assert.deepEqual(decode("commandcode:deepseek/v4:free"), { provider: "commandcode", model: "deepseek/v4:free" }, "a colon in the model name survives");
console.log("models: ok");
