// reasoning.js - 判断模型是否支持「推理等级」调节
// 约定：模型配置里显式写了 supports_reasoning 就以它为准；
// 否则按模型名推断（只认已知支持 reasoning 参数的族）。
'use strict';

// 这些模型族接受 reasoning_effort / thinking budget 之类的原生参数
const REASONING_PATTERNS = [
  /(^|[-_/])o1([-_]|$)/,        // OpenAI o1
  /(^|[-_/])o3([-_]|$)/,        // OpenAI o3
  /(^|[-_/])o4([-_]|$)/,        // OpenAI o4
  /(^|[-_/])r1([-_]|$)/,        // DeepSeek-R1 系列
  /reasoner/,                   // deepseek-reasoner
  /thinking/,                   // qwen3-thinking 等
  /qwq/,                        // Qwen QwQ
  /deepseek-r/
];

function supportsReasoning(modelCfg) {
  if (!modelCfg) return false;
  if (modelCfg.supports_reasoning != null) return !!modelCfg.supports_reasoning;
  const name = String(modelCfg.model || '').toLowerCase();
  if (!name) return false;
  return REASONING_PATTERNS.some((re) => re.test(name));
}

module.exports = { supportsReasoning };
