import { createPiRunClock, TOOL_APPROVAL_WAIT_TIMEOUT_MS } from './piAgentBudget';

describe('Pi run clock ownership', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('keeps a disposed clock closed even if an in-flight approval settles later', () => {
    const abort = jest.fn();
    const clock = createPiRunClock(Date.now() + 1000, abort);
    clock.beginApprovalWait();
    clock.dispose();
    clock.endApprovalWait();
    clock.beginApprovalWait();
    jest.advanceTimersByTime(TOOL_APPROVAL_WAIT_TIMEOUT_MS + 1000);
    expect(abort).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });
});
