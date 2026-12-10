// Optional helpers, loaded only when needed. If either fails to load, the engine keeps working without it.
const REC_VERSION = '1.3.1';   // @microsoft/recognizers-text-suite: reads numbers written as words or digits
const HF_VERSION = '4.2.0';    // @huggingface/transformers: runs a small contradiction model in the browser
const NLI_MODEL = 'Xenova/nli-deberta-v3-xsmall';

let recP = null, nliP = null;

export function loadRecognizers() {
  recP ||= (async () => {
    try {
      const m = await import(`https://esm.sh/@microsoft/recognizers-text-suite@${REC_VERSION}`);
      const R = m.recognizeNumber ? m : m.default;
      return { recognizeNumber: t => R.recognizeNumber(t, R.Culture.English) };
    } catch { return null; }
  })();
  return recP;
}

export function loadNli(onStatus = () => {}) {
  nliP ||= (async () => {
    try {
      onStatus('Loading the contradiction checker (the first time downloads a model)\u2026');
      const T = await import(`https://cdn.jsdelivr.net/npm/@huggingface/transformers@${HF_VERSION}`);
      T.env.allowLocalModels = false;
      const [tok, model] = await Promise.all([T.AutoTokenizer.from_pretrained(NLI_MODEL), T.AutoModelForSequenceClassification.from_pretrained(NLI_MODEL)]);
      const labels = model.config.id2label || {};
      return async (premise, hypothesis) => {
        const inputs = tok(premise, { text_pair: hypothesis, padding: true, truncation: true });
        const { logits } = await model(inputs);
        const l = Array.from(logits.data), mx = Math.max(...l), e = l.map(x => Math.exp(x - mx)), z = e.reduce((a, b) => a + b, 0), out = {};
        e.forEach((x, i) => { const n = String(labels[i] || '').toLowerCase(); out[n.includes('contra') ? 'contradiction' : n.includes('entail') ? 'entailment' : 'neutral'] = x / z; });
        return out;
      };
    } catch { return null; }
  })();
  return nliP;
}
