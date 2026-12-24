// Curated snapshot checked on 2026-11-09 (JST), using official catalogs/pricing.
// Free-tier models still require an eligible account. XPL is retained only as a
// suspended selection; its promotional badge is not proof of zero billing.
// Availability and rate limits can change; the server still validates every
// provider/model pair against this allowlist before forwarding a request.

export const PROVIDERS = Object.freeze({
  tokenharbor: Object.freeze({
    id: "tokenharbor", label: "Token Harbor",
    baseUrl: "https://tokenharbor.ai/v1", keyEnv: "TOKENHARBOR_API_KEY",
    // Gateway-specific controls are not documented; keep model-default thinking.
    supportsReasoning: true,
    freeLabel: "FREE · 枠制限あり", docsUrl: "https://www.tokenharbor.ai/docs/billing/cashback",
  }),
  gemini: Object.freeze({
    id: "gemini", label: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyEnv: "GEMINI_API_KEY", supportsReasoning: true,
    reasoningParameter: "reasoning_effort", defaultReasoningEffort: "low",
    freeLabel: "Free Tier専用キー要", docsUrl: "https://ai.google.dev/gemini-api/docs/pricing",
  }),
  groq: Object.freeze({
    id: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    keyEnv: "GROQ_API_KEY",
    supportsReasoning: true,
    freeLabel: "Free plan枠",
    docsUrl: "https://console.groq.com/docs/rate-limits",
  }),
  experientiallabs: Object.freeze({
    id: "experientiallabs",
    label: "Experiential Labs",
    baseUrl: "https://api.experientiallabs.ai/v1",
    keyEnv: "EXPERIENTIAL_LABS_API_KEY",
    supportsReasoning: true,
    reasoningParameter: "reasoning_effort",
    defaultReasoningEffort: "medium",
    freeLabel: "課金確認中・停止",
    docsUrl: "https://platform.experientiallabs.ai/models",
  }),
  crowllm: Object.freeze({
    id: "crowllm",
    label: "CrowLLM",
    baseUrl: "https://crowllm.com/v1",
    keyEnv: "CROWLLM_API_KEY",
    // OpenAI-compatible gateway; thinking controls are not documented, so the
    // model default is used (see adaptProviderBody).
    supportsReasoning: true,
    freeLabel: "FREE",
    docsUrl: "https://crowllm.com/pricing",
  }),
  openrouter: Object.freeze({
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    keyEnv: "OPENROUTER_API_KEY",
    freeLabel: "FREE",
    docsUrl: "https://openrouter.ai/docs/guides/routing/model-variants/free",
  }),
});

function model(provider, id, name, options = {}) {
  return Object.freeze({
    key: `${provider}:${id}`,
    provider,
    id,
    name,
    contextLength: options.contextLength || (provider === "gemini" || provider === "tokenharbor" ? 1048576 : provider === "groq" ? 131072 : null),
    maxOutputTokens: options.maxOutputTokens || (provider === "gemini" ? 65536 : provider === "tokenharbor" ? 128000 : provider === "groq" ? (id.startsWith("qwen/") ? 16384 : 65536) : null),
    vision: Boolean(options.vision),
    inputModalities: options.inputModalities || (options.vision ? ["text", "image"] : ["text"]),
    outputModalities: options.outputModalities || ["text"],
    supportsTools: options.supportsTools !== false,
    supportsReasoning: options.supportsReasoning !== false,
    ...(options.reasoningMode ? { reasoningMode: options.reasoningMode } : {}),
    supportsTemperature: options.supportsTemperature !== false,
    freeLabel: options.freeLabel || PROVIDERS[provider].freeLabel,
    note: options.note || "",
  });
}

// Retain the saved selection for a clear billing warning, but the server blocks
// XPL requests until account-specific free billing can be verified safely.
const EXPERIENTIAL_SUSPENDED_MODELS = Object.freeze([
  {
    id: "qwen3.8-flash-next-uncensored",
    name: "Qwen3.8 Flash Next Uncensored",
    vision: false,
    supportsTools: true,
    supportsReasoning: true,
    supportsTemperature: true,
    freeLabel: "課金確認中・停止",
    note: "無料表示と従量料金が併存し課金報告あり。無料適用を保証できないため、このアプリからXPLへの送信は停止中。",
  },
]);

const EXPERIENTIAL_MODEL_CATALOG = EXPERIENTIAL_SUSPENDED_MODELS.map(
  ({ id, name, ...options }) => model("experientiallabs", id, name, options),
);

const OPENROUTER_FREE_MODELS = Object.freeze([
  ["liquid/lfm-3-1.7b:free","LFM3-1.7B",{"vision":false,"contextLength":262144,"maxOutputTokens":8192,"supportsTools":true,"supportsReasoning":true}],
  ["recursive/flint-v1.0:free","Flint",{"vision":false,"contextLength":262144,"maxOutputTokens":235929,"supportsTools":true,"supportsReasoning":true}],
  ["xingchen-agi/xing4.0-29b-a4b:free","Xing4.0 29B A4B",{"vision":false,"contextLength":262144,"maxOutputTokens":235929,"supportsTools":true,"supportsReasoning":true}],
  ["nvidia/nemotron-3.5-super-vl:free","Nemotron 3.5 Super VL",{"vision":true,"contextLength":1000000,"maxOutputTokens":131072,"supportsTools":true,"supportsReasoning":true}],
  ["dots-studio/dots-3-note-preview:free","Dots3-Note Preview",{"vision":true,"contextLength":512000,"maxOutputTokens":460800,"supportsTools":true,"supportsReasoning":true,"freeLabel":"FREE · 12/31","note":"OpenRouter free endpoint expires 2026-12-31."}],
  ["liquid/lfm-2.5-2.6b:free","LFM2.5-2.6B",{"vision":false,"contextLength":65536,"maxOutputTokens":8192,"supportsTools":true,"supportsReasoning":true,"freeLabel":"FREE · 11/13","note":"OpenRouter free endpoint expires 2026-11-13."}],
  ["nvidia/nemotron-3.5-lightning:free","Nemotron 3.5 Lightning",{"vision":false,"contextLength":1000000,"maxOutputTokens":65536,"supportsTools":true,"supportsReasoning":true}],
  ["cohere/north-mini-code:free","North Mini Code",{"vision":false,"contextLength":256000,"maxOutputTokens":64000,"supportsTools":true,"supportsReasoning":true}],
  ["nvidia/nemotron-3-ultra-550b-a55b:free","Nemotron 3 Ultra",{"vision":false,"contextLength":1000000,"maxOutputTokens":65536,"supportsTools":true,"supportsReasoning":true}],
  ["nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free","Nemotron 3 Nano Omni",{"vision":true,"contextLength":256000,"maxOutputTokens":65536,"supportsTools":true,"supportsReasoning":true}],
  ["google/gemma-4-26b-a4b-it:free","Gemma 4 26B A4B",{"vision":true,"contextLength":262144,"maxOutputTokens":32768,"supportsTools":true,"supportsReasoning":true}],
  ["google/gemma-4-31b-it:free","Gemma 4 31B",{"vision":true,"contextLength":262144,"maxOutputTokens":32768,"supportsTools":true,"supportsReasoning":true}],
  ["openrouter/free","Free Models Router",{"vision":true,"contextLength":200000,"maxOutputTokens":null,"supportsTools":true,"supportsReasoning":true}]
]);

// CrowLLM routes priced at exactly zero (quota_type 0, model_ratio 0,
// model_price 0) in https://crowllm.com/api/pricing on 2026-12-17. Some other
// ":free" IDs there are charged and are excluded. Capabilities are set only
// from CrowLLM's official facts or the same model's OpenRouter listing;
// otherwise image input stays off, and tools are offered: the client falls back
// to a tool-free request if the upstream rejects them.
const CROWLLM_NOTE = "CrowLLMの料金表で無料（料金0）を確認したルートです。";
const CROWLLM_UNVERIFIED = CROWLLM_NOTE + "Tool対応は未公表のため送信して試し、拒否された場合は会話のみに切り替えます。画像入力は未確認のため無効です。";
const CROWLLM_FREE_MODELS = Object.freeze([
  ["minimax-m3.1-flash:free", "MiniMax M3.1 Flash", { vision: true, inputModalities: ["text", "image"], contextLength: 1000000, maxOutputTokens: 524288, note: CROWLLM_NOTE }],
  ["step-5-preview:free", "Step 5 Preview", { vision: true, inputModalities: ["text", "image"], contextLength: 1000000, maxOutputTokens: 65536, note: CROWLLM_NOTE }],
  ["nemotron-3-ultra-550b-a55b:free", "Nemotron 3 Ultra", { contextLength: 1000000, maxOutputTokens: 65536, note: CROWLLM_NOTE }],
  ["nemotron-3.5-super-vl:free", "Nemotron 3.5 Super VL", { vision: true, inputModalities: ["text", "image"], contextLength: 1000000, maxOutputTokens: 131072, note: CROWLLM_NOTE }],
  ["nemotron-3.5-super-vl-120b-a12b:free", "Nemotron 3.5 Super VL 120B", { vision: true, inputModalities: ["text", "image"], contextLength: 1000000, maxOutputTokens: 131072, note: CROWLLM_NOTE }],
  ["nemotron-3.5-lightning-30b-a3b:free", "Nemotron 3.5 Lightning", { contextLength: 1000000, maxOutputTokens: 65536, note: CROWLLM_NOTE }],
  ...[
    ["particle-1:free", "Particle 1"], ["particle-1-uncensored:free", "Particle 1 Uncensored"], ["muse-ember-1-1:free", "Muse Ember 1.1"],
    ["laguna-xs-2.1:free", "Laguna XS 2.1"], ["glm-4.6v-flash:free", "GLM 4.6V Flash"], ["solar-mini4:free", "Solar Mini 4"],
    ["nemotron-3-ultra-550b-a55b-uncensored:free", "Nemotron 3 Ultra Uncensored"], ["nemotron-3.5-lightning-30b-a3b-uncensored:free", "Nemotron 3.5 Lightning Uncensored"],
    ["nemotron-3.5-bolt-e4b:free", "Nemotron 3.5 Bolt E4B"], ["k2-horizon-375b-a23b:free", "K2 Horizon 375B"], ["k2-horizon-375b-a23b-uncensored:free", "K2 Horizon 375B Uncensored"],
    ["jais-3-mova-36b-a4b:free", "Jais 3 Mova 36B"], ["crow-roleplay:free", "Crow Roleplay"],
  ].map(([id, name]) => [id, name, { note: CROWLLM_UNVERIFIED }]),
]);
const CROWLLM_MODEL_CATALOG = CROWLLM_FREE_MODELS.map(([id, name, options]) => model("crowllm", id, name, options));

const OPENROUTER_MODEL_CATALOG = OPENROUTER_FREE_MODELS.map(
  ([id, name, options]) => model("openrouter", id, name, options),
);

export const MODEL_CATALOG = Object.freeze([
  // Official page's freeRows checked 2026-11-09 JST. Never substitute paid base IDs.
  ...[
    ["deepseek-v4.1-flash:free", "DeepSeek V4.1 Flash", "無料枠の対象ルートです。"],
    ["mimo-v2.6-flash:free", "MiMo V2.6 Flash", "無料枠の対象ルートです。"],
  ].map(([id, name, note]) => model("tokenharbor", id, name, {
    vision: true, reasoningMode: "automatic",
    note: `${note} Token Harbor側で無料モデルを有効化してください。無料ルートでは入力・出力が保存される場合があります。Thinkingはモデルの自動設定を使用し、返された内容を表示します。ゲートウェイでの強制ON/OFFは未確認です。`,
  })),
  ...["3.8-flash", "3.7-flash", "3.6-flash", "3.5-flash", "3.5-flash-lite", "3.1-flash-lite", "3-flash-preview", "2.5-pro", "2.5-flash", "2.5-flash-lite"].map(version =>
    model("gemini", `gemini-${version}`, `Gemini ${version.replace(/-/g, " ")}`, {
      vision: true, note: "Google AI StudioでFree Tierのプロジェクトのキーを使用。有料プロジェクトのキーでは課金されます。無料枠の入力は製品改善に利用される場合があります。"
        +(version==="3.7-flash"?" 互換ID。Google側でGemini 3.8 Flashへ自動転送されます。":"")
        +(version==="3.5-flash"?" 互換ID。Google側でGemini 3.6 Flashへ自動転送されます。":"")
        +(["2.5-pro","2.5-flash"].includes(version)?" 旧モデルを過去に利用した既存利用者向け。2026-12-01からGoogle側で後継Flashへ自動転送予定。新規プロジェクトではGemini 3.8 Flashまたは3.5 Flash-Liteを使用してください。":""),
    })),
  // Groq Free Plan Limits: chat-capable models from the current catalog.
  model("groq", "openai/gpt-oss-120b", "GPT OSS 120B"),
  model("groq", "openai/gpt-oss-20b", "GPT OSS 20B"),
  model("groq", "openai/gpt-oss-safeguard-20b", "GPT OSS Safeguard 20B", { supportsTools: false, supportsReasoning: false }),
  model("groq", "qwen/qwen3.8-27b", "Qwen3.8 27B", { vision: true }),

  // Suspended Experiential Labs selection (not an assertion of free billing).
  ...EXPERIENTIAL_MODEL_CATALOG,

  // OpenRouter zero-priced text-generation endpoints checked on 2026-11-09.
  ...OPENROUTER_MODEL_CATALOG,

  // CrowLLM zero-priced routes checked on 2026-12-17.
  ...CROWLLM_MODEL_CATALOG,
]);

export const DEFAULT_MODEL = MODEL_CATALOG.find(
  (entry) => entry.provider === "openrouter" && entry.id === "nvidia/nemotron-3-ultra-550b-a55b:free",
);
export const DEFAULT_MODEL_KEY = DEFAULT_MODEL.key;

export function findModel(providerId, modelId) {
  return MODEL_CATALOG.find((entry) => entry.provider === providerId && entry.id === modelId) || null;
}

export function providerFor(providerId) {
  return PROVIDERS[providerId] || null;
}

export { model as createCatalogModel };
