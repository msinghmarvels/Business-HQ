import Anthropic from '@anthropic-ai/sdk';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

const SCHEMA = {
  type: 'object',
  properties: {
    is_payment_slip: { type: 'boolean', description: 'true if this is a payment receipt, transfer slip, deposit slip, or a message saying a specific payment has been sent/made' },
    payer: { type: 'string', description: 'Name of the person or business who sent/paid the money. Empty string if not shown.' },
    payee: { type: 'string', description: 'Name of the person or business who received the money. Empty string if not shown.' },
    amount: { type: 'string', description: 'Amount with currency as written, e.g. "₹12,500.00" or "1,000 USDT". Empty string if not shown.' },
    currency: { type: 'string', description: 'Currency code or crypto ticker of the payment, upper case, e.g. "INR", "USD", "USDT". Empty string if not shown.' },
    date: { type: 'string', description: 'Payment date as written on the slip. Empty string if not shown.' },
    reference: { type: 'string', description: 'Transaction / UTR / reference number. Empty string if not shown.' },
  },
  required: ['is_payment_slip', 'payer', 'payee', 'amount', 'currency', 'date', 'reference'],
  additionalProperties: false,
};

const PROMPT =
  'Read this payment slip (or chat message about a payment) and extract who paid (payer), who received the money (payee), the amount, ' +
  'the currency (e.g. INR, USDT), the payment date and the reference number / transaction hash. Copy names exactly as printed (bank slips often say ' +
  '"From"/"To", "Sender"/"Beneficiary", "Paid by"/"Paid to", or "Debited from"/"Credited to"). ' +
  'Use an empty string for anything that is not on the slip; never guess.';

/**
 * Reads payer/payee/amount from a slip image or PDF with Claude.
 * Credentials: readSlips.apiKey in config.json, else ANTHROPIC_API_KEY or an `ant auth login` profile.
 */
export function createExtractor({ apiKey, model = 'claude-opus-5-5', client } = {}) {
  const anthropic = client || new Anthropic(apiKey ? { apiKey } : {});

  return async function extract(slip) {
    let fileBlock;
    const data = slip.data.toString('base64');
    if (slip.mimetype === 'application/pdf') {
      fileBlock = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } };
    } else if (IMAGE_TYPES.includes(slip.mimetype)) {
      fileBlock = { type: 'image', source: { type: 'base64', media_type: slip.mimetype, data } };
    } else if (slip.mimetype === 'text/plain') {
      fileBlock = { type: 'text', text: `Chat message:\n"""\n${slip.data.toString('utf8')}\n"""` };
    } else {
      throw new Error(`can't read ${slip.mimetype} files`);
    }

    let response;
    try {
      response = await anthropic.beta.messages.create({
      model,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content: [fileBlock, { type: 'text', text: PROMPT + (slip.caption ? `\nSender's note: ${slip.caption}` : '') }] }],
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw new Error('the Claude API key is wrong (check readSlips.apiKey)');
      if (err instanceof Anthropic.PermissionDeniedError) throw new Error(`the Claude API key isn't allowed to do this: ${err.message}`);
      if (err instanceof Anthropic.RateLimitError) throw new Error('Claude API rate limit reached, try again in a minute');
      if (err instanceof Anthropic.BadRequestError && /credit/i.test(err.message)) throw new Error('your Claude API account has no credit left (add some under Billing)');
      if (err instanceof Anthropic.APIError) throw new Error(`Claude API error ${err.status ?? ''}: ${err.message}`);
      throw err;
    }

    if (response.stop_reason === 'refusal') throw new Error('Claude declined to read this slip');
    if (response.stop_reason === 'max_tokens') throw new Error('reading the slip was cut off');
    const text = response.content.find((b) => b.type === 'text')?.text;
    if (!text) throw new Error('no answer from Claude');
    return JSON.parse(text);
  };
}
