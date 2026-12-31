// AI Configuration for MarkMate
// This file contains settings for OpenAI and Anthropic API calls and document processing
//
// NOTE: MarkMate includes explicit instructions to counteract AI positive bias
// (the tendency of GenAI models to be overly positive/encouraging in assessments).
// See AI_POSITIVE_BIAS_MITIGATION.md for details on how realistic assessment is enforced.

const envInt = (name, fallback) => {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

// ---------------------------------------------------------------------------
// Model selection. Every model can be changed with an environment variable, so a model
// deprecation or upgrade needs a restart (pm2 restart --update-env), not a code change.
//
// Three tiers per provider (most specific setting wins):
//   1. <PROVIDER>_MODEL_TASK_<TASK>   e.g. OPENAI_MODEL_TASK_DOCUMENT_CHAT=...
//      <PROVIDER>_MODEL_<DOC_TYPE>    e.g. OPENAI_MODEL_TREATISE=..., ANTHROPIC_MODEL_ASSIGNMENT=...
//   2. <PROVIDER>_MODEL_LARGE | _SMALL | _FAST   (the tier the task or document type uses)
//   3. the defaults below
//   large: long or high-stakes marking (treatise, thesis, exam, memo), detailed review, chat
//   small: everyday marking and generation
//   fast:  quick helper calls (classification, note placement, image text)
// ---------------------------------------------------------------------------
const DEFAULT_TIER_MODELS = {
  openai: { large: 'gpt-6.2-sol', small: 'gpt-6-luna', fast: 'gpt-6-luna' },
  anthropic: { large: 'claude-opus-5-5', small: 'claude-sonnet-5-5', fast: 'claude-haiku-5-5' }
};

const envModel = (name) => {
  const value = String(process.env[name] || '').trim();
  return value || null;
};
const envKey = (value) => String(value).replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();

const tierModel = (provider, tier) =>
  envModel(`${provider.toUpperCase()}_MODEL_${tier.toUpperCase()}`) || DEFAULT_TIER_MODELS[provider][tier];

// Tier models as set when the server started (like every other model setting here).
const STARTUP_TIER_MODELS = Object.fromEntries(Object.entries(DEFAULT_TIER_MODELS).map(([provider, tiers]) => [
  provider,
  Object.fromEntries(Object.keys(tiers).map((tier) => [tier, tierModel(provider, tier)]))
]));

const docTypeModel = (provider, docType, tier) =>
  envModel(`${provider.toUpperCase()}_MODEL_${envKey(docType)}`) || tierModel(provider, tier);

const taskModel = (provider, task, tier) =>
  envModel(`${provider.toUpperCase()}_MODEL_TASK_${envKey(task)}`) || tierModel(provider, tier);

// Which tier each document type uses.
const DOC_TYPE_TIERS = {
  openai: {
    treatise: 'large', assignment: 'small', code: 'large', project_proposal: 'small', proposal: 'small',
    exam: 'large', question_paper: 'large', memo: 'large', report: 'small', default: 'small'
  },
  anthropic: {
    treatise: 'large', assignment: 'small', code: 'small', project_proposal: 'small', proposal: 'small',
    exam: 'large', question_paper: 'large', memo: 'large', report: 'small', default: 'small'
  }
};
const modelsFor = (provider) => Object.fromEntries(
  Object.entries(DOC_TYPE_TIERS[provider]).map(([docType, tier]) => [docType, docTypeModel(provider, docType, tier)])
);

// Document types marked with another type's settings.
const DOCUMENT_TYPE_ALIASES = { thesis: 'treatise', dissertation: 'treatise', mini_dissertation: 'treatise' };

// How many tokens one request can hold (prompt and reply). Raise it in .env when the configured
// model accepts more: a too-high value makes long requests fail.
const CONTEXT_WINDOW_DEFAULTS = { openai: 128000, anthropic: 200000, ollama: 128000 };

module.exports = {
  // Tokens one request can hold for a provider (OPENAI_CONTEXT_TOKENS, ANTHROPIC_CONTEXT_TOKENS).
  getContextWindowTokens: (provider) => {
    const name = String(provider || 'openai').toLowerCase();
    const configured = Number.parseInt(process.env[`${name.toUpperCase()}_CONTEXT_TOKENS`] || '', 10);
    return Number.isFinite(configured) && configured >= 8000 ? configured : (CONTEXT_WINDOW_DEFAULTS[name] || 128000);
  },

  // Default AI provider: 'openai', 'anthropic', or 'ollama'
  // Can be overridden via AI_PROVIDER environment variable
  defaultProvider: process.env.AI_PROVIDER || 'openai',

  // Document processing limits
  documentLimits: {
    // Maximum characters to process for different document types
    // These are prompt-processing caps, not PDF extraction caps. Extracted text is stored in full.
    treatise: envInt('MARKING_TREATISE_MAX_CHARS', 800000),
    assignment: envInt('MARKING_ASSIGNMENT_MAX_CHARS', 60000),
    code: envInt('MARKING_CODE_MAX_CHARS', 120000),
    project_proposal: envInt('MARKING_PROJECT_PROPOSAL_MAX_CHARS', 120000),
    proposal: envInt('MARKING_PROJECT_PROPOSAL_MAX_CHARS', 120000),
    report: envInt('MARKING_REPORT_MAX_CHARS', 60000),
    exam: envInt('MARKING_EXAM_MAX_CHARS', 80000),
    question_paper: envInt('MARKING_QUESTION_PAPER_MAX_CHARS', 60000),
    memo: envInt('MARKING_MEMO_MAX_CHARS', 80000),
    default: envInt('MARKING_DEFAULT_MAX_CHARS', 60000)
  },

  // OpenAI API settings (models: the tiers above, e.g. gpt-6.2-sol / gpt-6-luna)
  openai: {
    // Per document type; see "Model selection" above to change them.
    models: modelsFor('openai'),
    
    // Token limits for different document types
    // Allow enough output for full JSON (scores, feedback, corrections, language_errors)
    maxTokens: {
      treatise: 32000,
      assignment: 32000,
      code: 32000,
      project_proposal: 32000,
      proposal: 32000,
      exam: 32000,
      report: 32000,
      question_paper: 32000,
      memo: 32000,
      default: 32000
    },
    
    // Temperature settings for different evaluation types
    // Moderate temperatures allow variation while maintaining accuracy
    // Increased from very low (0.05-0.1) to moderate (0.3-0.4) to allow unique evaluation per submission
    temperature: {
      treatise: 0.4,       // Moderate for varied but accurate academic evaluation
      assignment: 0.3,      // Moderate for natural variation in marking
      code: 0.2,
      project_proposal: 0.3,
      proposal: 0.3,
      exam: 0.25,
      report: 0.3,         // Moderate for varied report marking
      question_paper: 0.25, // Slightly lower for objective marking but still allows variation
      memo: 0.25,          // Slightly lower for memo-based marking but still allows variation
      default: 0.3         // Moderate default for natural variation
    }
  },

  // Anthropic (Claude 4) API settings
  anthropic: {
    models: modelsFor('anthropic'),

    maxTokens: {
      treatise: 32000,
      assignment: 32000,
      code: 32000,
      project_proposal: 32000,
      proposal: 32000,
      exam: 32000,
      report: 32000,
      question_paper: 32000,
      memo: 32000,
      default: 32000
    },

    temperature: {
      treatise: 0.4,
      assignment: 0.3,
      code: 0.2,
      project_proposal: 0.3,
      proposal: 0.3,
      exam: 0.25,
      report: 0.3,
      question_paper: 0.25,
      memo: 0.25,
      default: 0.3
    }
  },

  // Ollama (local LLM) settings
  // Set OLLAMA_MODEL env var to choose a model (default: llama3.2)
  // Set OLLAMA_BASE_URL to point at a non-default Ollama instance
  ollama: (() => {
    const model = process.env.OLLAMA_MODEL || 'llama3.2';
    const allTypes = ['treatise','assignment','code','project_proposal','proposal','exam','question_paper','memo','report','default'];
    const models = Object.fromEntries(allTypes.map(t => [t, model]));
    const maxTokens = Object.fromEntries(allTypes.map(t => [t, 8192]));
    const temperature = {
      treatise: 0.4, assignment: 0.3, code: 0.2,
      project_proposal: 0.3, proposal: 0.3, exam: 0.25,
      report: 0.3, question_paper: 0.25, memo: 0.25, default: 0.3
    };
    return { models, maxTokens, temperature };
  })(),

  // Task-specific overrides so lightweight extraction/classification work
  // does not accidentally inherit large marking budgets.
  taskProfiles: {
    classification: {
      openai: { model: taskModel('openai', 'classification', 'small'), maxTokens: 220, temperature: 0.1 },
      anthropic: { model: taskModel('anthropic', 'classification', 'fast'), maxTokens: 220, temperature: 0.1 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 220, temperature: 0.1 }
    },
    structuredExtraction: {
      openai: { model: taskModel('openai', 'structuredExtraction', 'small'), maxTokens: 8000, temperature: 0.2 },
      anthropic: { model: taskModel('anthropic', 'structuredExtraction', 'small'), maxTokens: 8000, temperature: 0.2 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 4096, temperature: 0.2 }
    },
    assessmentGeneration: {
      openai: { model: taskModel('openai', 'assessmentGeneration', 'small'), maxTokens: 32000, temperature: 0.6 },
      anthropic: { model: taskModel('anthropic', 'assessmentGeneration', 'small'), maxTokens: 16000, temperature: 0.6 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 4096, temperature: 0.6 }
    },
    contentGeneration: {
      openai: { model: taskModel('openai', 'contentGeneration', 'small'), maxTokens: 32000, temperature: 0.55 },
      anthropic: { model: taskModel('anthropic', 'contentGeneration', 'small'), maxTokens: 16000, temperature: 0.55 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 4096, temperature: 0.55 }
    },
    practicalGeneration: {
      openai: { model: taskModel('openai', 'practicalGeneration', 'small'), maxTokens: 24000, temperature: 0.45 },
      anthropic: { model: taskModel('anthropic', 'practicalGeneration', 'small'), maxTokens: 16000, temperature: 0.45 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 4096, temperature: 0.45 }
    },
    // Section-by-section comments on a treatise, thesis or dissertation (one call per part).
    detailedReview: {
      // OpenAI reasoning models count hidden reasoning against this limit, so leave room for it.
      openai: { model: taskModel('openai', 'detailedReview', 'large'), maxTokens: 16000, temperature: 0.3 },
      anthropic: { model: taskModel('anthropic', 'detailedReview', 'small'), maxTokens: 4000, temperature: 0.3 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 4000, temperature: 0.3 }
    },
    // Lecturer questions about a marked document (with its text, marking and revision changes).
    documentChat: {
      openai: { model: taskModel('openai', 'documentChat', 'large'), maxTokens: 8000, temperature: 0.3 },
      anthropic: { model: taskModel('anthropic', 'documentChat', 'small'), maxTokens: 1500, temperature: 0.3 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 1500, temperature: 0.3 }
    },
    // Copy-editing check (spelling, grammar, punctuation, referencing) on revisions, part by part.
    editingCheck: {
      // Room for hidden reasoning on OpenAI reasoning models plus a long list of issues.
      openai: { model: taskModel('openai', 'editingCheck', 'small'), maxTokens: 16000, temperature: 0.1 },
      anthropic: { model: taskModel('anthropic', 'editingCheck', 'small'), maxTokens: 8000, temperature: 0.1 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 4000, temperature: 0.1 }
    },
    // "Improvements to be made" table for a marked revision (one call).
    // Chapter-by-chapter marking of long research documents: the rubric as a checklist (once per
    // rubric) and each chapter read against it.
    rubricChecklist: {
      openai: { model: taskModel('openai', 'rubricChecklist', 'large'), maxTokens: 12000, temperature: 0.2 },
      anthropic: { model: taskModel('anthropic', 'rubricChecklist', 'large'), maxTokens: 6000, temperature: 0.2 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 4000, temperature: 0.2 }
    },
    chapterAssessment: {
      openai: { model: taskModel('openai', 'chapterAssessment', 'large'), maxTokens: 12000, temperature: 0.2 },
      anthropic: { model: taskModel('anthropic', 'chapterAssessment', 'large'), maxTokens: 6000, temperature: 0.2 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 4000, temperature: 0.2 }
    },
    addonSetup: {
      openai: { model: taskModel('openai', 'addonSetup', 'small'), maxTokens: 6000, temperature: 0.2 },
      anthropic: { model: taskModel('anthropic', 'addonSetup', 'small'), maxTokens: 3000, temperature: 0.2 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 2000, temperature: 0.2 }
    },
    improvementPlan: {
      openai: { model: taskModel('openai', 'improvementPlan', 'large'), maxTokens: 12000, temperature: 0.2 },
      anthropic: { model: taskModel('anthropic', 'improvementPlan', 'small'), maxTokens: 8000, temperature: 0.2 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 4000, temperature: 0.2 }
    },
    anchorExtraction: {
      openai: { model: taskModel('openai', 'anchorExtraction', 'fast'), maxTokens: 250, temperature: 0.1 },
      anthropic: { model: taskModel('anthropic', 'anchorExtraction', 'fast'), maxTokens: 250, temperature: 0.1 },
      ollama: { model: process.env.OLLAMA_MODEL || 'llama3.2', maxTokens: 250, temperature: 0.1 }
    },
    visionOCR: {
      openai: { model: taskModel('openai', 'visionOCR', 'fast'), maxTokens: 4000, temperature: 0.2 },
      anthropic: { model: taskModel('anthropic', 'visionOCR', 'fast'), maxTokens: 4000, temperature: 0.2 }
    },
    visionMCQ: {
      openai: { model: taskModel('openai', 'visionMCQ', 'fast'), maxTokens: 350, temperature: 0.1 },
      anthropic: { model: taskModel('anthropic', 'visionMCQ', 'fast'), maxTokens: 350, temperature: 0.1 }
    }
  },

  // Cost estimation (pricing as of 2025; GPT-5.2 is higher than GPT-4o)
  pricing: {
    openai: {
      promptTokens: 0.00175,   // $1.75 per 1M input (GPT-5.2)
      completionTokens: 0.014  // $14 per 1M output (GPT-5.2)
    },
    anthropic: {
      promptTokens: 0.003,      // $0.003 per 1K prompt tokens (Claude 3.5 Sonnet)
      completionTokens: 0.015    // $0.015 per 1K completion tokens (Claude 3.5 Sonnet)
    },
    ollama: {
      promptTokens: 0,  // Local inference — no API cost
      completionTokens: 0
    }
  },

  // Get configuration for a specific document type and provider
  getConfig: function(documentType = 'default', provider = null) {
    const selectedProvider = provider || this.defaultProvider;
    // A doctoral thesis or a dissertation is marked like a treatise (length limit, model, tokens).
    documentType = DOCUMENT_TYPE_ALIASES[documentType] || documentType;
    const providerConfig = this[selectedProvider];
    
    if (!providerConfig) {
      throw new Error(`Invalid provider: ${selectedProvider}. Must be 'openai', 'anthropic', or 'ollama'`);
    }

    return {
      provider: selectedProvider,
      maxTextLength: this.documentLimits[documentType] || this.documentLimits.default,
      model: providerConfig.models[documentType] || providerConfig.models.default,
      maxTokens: providerConfig.maxTokens[documentType] || providerConfig.maxTokens.default,
      temperature: providerConfig.temperature[documentType] || providerConfig.temperature.default
    };
  },

  // The model for a tier ('large' | 'small' | 'fast'), after environment overrides.
  getTierModel: function(provider, tier) {
    const selected = provider || this.defaultProvider;
    if (selected === 'ollama') return process.env.OLLAMA_MODEL || 'llama3.2';
    if (!DEFAULT_TIER_MODELS[selected] || !DEFAULT_TIER_MODELS[selected][tier]) {
      throw new Error(`Unknown model tier ${tier} for provider ${selected}`);
    }
    return STARTUP_TIER_MODELS[selected][tier];
  },

  getTaskConfig: function(taskName, provider = null) {
    const selectedProvider = provider || this.defaultProvider;
    const profile = this.taskProfiles[taskName];
    if (!profile) {
      throw new Error(`Unknown AI task profile: ${taskName}`);
    }

    const providerProfile = profile[selectedProvider] || profile.openai || profile.anthropic;
    if (!providerProfile) {
      throw new Error(`No AI task profile for task ${taskName} and provider ${selectedProvider}`);
    }

    return {
      provider: selectedProvider,
      model: providerProfile.model,
      maxTokens: providerProfile.maxTokens,
      temperature: providerProfile.temperature
    };
  },

  // Estimate cost based on token usage and provider
  estimateCost: function(promptTokens, completionTokens, provider = null) {
    const selectedProvider = provider || this.defaultProvider;
    const pricing = this.pricing[selectedProvider];
    
    if (!pricing) {
      console.warn(`No pricing info for provider ${selectedProvider}, using OpenAI pricing`);
      const defaultPricing = this.pricing.openai;
      const promptCost = (promptTokens / 1000) * defaultPricing.promptTokens;
      const completionCost = (completionTokens / 1000) * defaultPricing.completionTokens;
      return promptCost + completionCost;
    }
    
    const promptCost = (promptTokens / 1000) * pricing.promptTokens;
    const completionCost = (completionTokens / 1000) * pricing.completionTokens;
    return promptCost + completionCost;
  }
};
