import { describe, expect, it } from 'vitest';
import { localRecordUnsaved, unsavedRecordMessage } from './broadcastRecord.js';

describe('broadcast local record', () => {
  it('treats a missing flag as saved', () => {
    expect(localRecordUnsaved({ success: true, spend_tx_id: 'abc' })).toBe(false);
    expect(localRecordUnsaved({ success: true, local_record: 'saved' })).toBe(false);
  });

  it('keeps the transaction id when the local record did not save', () => {
    expect(localRecordUnsaved({ success: true, local_record: 'unsaved', spend_tx_id: 'abc' })).toBe(true);
    expect(unsavedRecordMessage('abc')).toBe('The node accepted abc. The local record did not save.');
  });
});
