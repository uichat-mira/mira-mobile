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

describe('inactive JS timers on mobile', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('checks elapsed time before any resumed effect even if the timer has not fired', () => {
    const abort = jest.fn();
    const clock = createPiRunClock(Date.now() + 100, abort);
    jest.setSystemTime(Date.now() + 101);
    clock.checkDeadline();
    expect(clock.timedOut).toBe(true);
    expect(abort).toHaveBeenCalledTimes(1);
    clock.dispose();
  });

  it('never dispatches an approval that expired while the process was frozen', () => {
    const abort = jest.fn();
    const clock = createPiRunClock(Date.now() + 100, abort);
    clock.beginApprovalWait();
    jest.setSystemTime(Date.now() + TOOL_APPROVAL_WAIT_TIMEOUT_MS + 1);
    clock.endApprovalWait();
    expect(clock.approvalExpired).toBe(true);
    expect(clock.timedOut).toBe(false);
    expect(abort).toHaveBeenCalledTimes(1);
    clock.dispose();
  });
});
