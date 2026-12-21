import { act, fireEvent, render, screen } from '@testing-library/react';

import { createRoutesStub } from 'react-router';

import { useIdleTimer } from 'react-idle-timer';
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionTimeoutProps } from '~/components/session-timeout';
import SessionTimeout from '~/components/session-timeout';

vi.mock(import('react-idle-timer'));

describe('SessionTimeout', () => {
  const mockActivate = vi.fn();
  const mockIsPrompted = vi.fn();
  const mockGetRemainingTime = vi.fn();

  beforeEach(() => {
    (useIdleTimer as Mock).mockReturnValue({
      activate: mockActivate,
      isPrompted: mockIsPrompted,
      getRemainingTime: mockGetRemainingTime,
    });
  });

  const setup = (props: Partial<SessionTimeoutProps> = {}) => {
    const defaultProps: SessionTimeoutProps = {
      analyticsArea: 'CDCP Online Application Form',
      promptBeforeIdle: 30_000,
      timeout: 60_000,
      onSessionEnd: vi.fn(),
      onSessionExtend: vi.fn(),
    };

    const RoutesStub = createRoutesStub([
      {
        Component: () => <SessionTimeout {...defaultProps} {...props} />,
        path: '/',
      },
    ]);

    return render(<RoutesStub />);
  };

  it('should render the session timeout dialog when prompted with area-scoped analytics attributes', () => {
    mockIsPrompted.mockReturnValue(true);

    setup({ analyticsArea: 'CDCP Applicant Profile-Protected' });

    expect(screen.getByText('sessionTimeout.header')).toBeInTheDocument();
    expect(screen.getByText('sessionTimeout.endSession')).toHaveAttribute('data-gc-analytics-customclick', 'ESDC-EDSC:CDCP Applicant Profile-Protected:End session now click');
    expect(screen.getByText('sessionTimeout.continueSession')).toHaveAttribute('data-gc-analytics-customclick', 'ESDC-EDSC:CDCP Applicant Profile-Protected:Continue session click');
  });

  it('should call `onSessionEnd` when the "End Session" button is clicked', () => {
    const onSessionEnd = vi.fn();
    mockIsPrompted.mockReturnValue(true);

    setup({ onSessionEnd });

    const endSessionButton = screen.getByText('sessionTimeout.endSession');

    act(() => {
      fireEvent.click(endSessionButton);
    });

    expect(onSessionEnd).toHaveBeenCalled();
  });

  it('should call `onSessionExtend` when the "Continue Session" button is clicked', () => {
    const onSessionExtend = vi.fn();
    mockIsPrompted.mockReturnValue(true);

    setup({ onSessionExtend });

    const continueSessionButton = screen.getByText('sessionTimeout.continueSession');

    act(() => {
      fireEvent.click(continueSessionButton);
    });

    expect(onSessionExtend).toHaveBeenCalled();
  });

  it('should activate the IdleTimer on location change', () => {
    mockIsPrompted.mockReturnValue(false);

    setup();

    expect(mockActivate).toHaveBeenCalled();
  });

  it('should update the remaining time every second', () => {
    mockIsPrompted.mockReturnValue(true);
    mockGetRemainingTime.mockReturnValue(50_000);

    vi.useFakeTimers({ shouldAdvanceTime: true });

    setup();

    expect(screen.getByText(`{"key":"sessionTimeout.description","options":{"timeRemaining":"0:50"}}`)).toBeInTheDocument();

    act(() => {
      mockGetRemainingTime.mockReturnValue(49_000);
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText(`{"key":"sessionTimeout.description","options":{"timeRemaining":"0:49"}}`)).toBeInTheDocument();
  });

  it('activates the IdleTimer only when onSessionExtend does not return false', async () => {
    mockIsPrompted.mockReturnValue(true);

    const onExtendRejected = vi.fn().mockResolvedValue(false);
    const { unmount } = setup({ onSessionExtend: onExtendRejected });
    mockActivate.mockClear();

    await act(async () => {
      fireEvent.click(screen.getByText('sessionTimeout.continueSession'));
      await Promise.resolve();
    });
    expect(onExtendRejected).toHaveBeenCalledOnce();
    expect(mockActivate).not.toHaveBeenCalled();

    unmount();

    const onExtendSucceeded = vi.fn().mockResolvedValue(true);
    setup({ onSessionExtend: onExtendSucceeded });
    mockActivate.mockClear();

    await act(async () => {
      fireEvent.click(screen.getByText('sessionTimeout.continueSession'));
      await Promise.resolve();
    });
    expect(onExtendSucceeded).toHaveBeenCalledOnce();
    expect(mockActivate).toHaveBeenCalledOnce();
  });

  it('calls onSessionEnd when idle expiry occurs during a rejecting onSessionExtend', async () => {
    let capturedOnIdle: (() => void) | undefined;
    (useIdleTimer as Mock).mockImplementation((opts: { onIdle?: () => void }) => {
      capturedOnIdle = opts.onIdle;
      return {
        activate: mockActivate,
        isPrompted: () => true,
        getRemainingTime: () => 0,
      };
    });

    let rejectExtend!: (error: Error) => void;
    const onSessionExtend = vi.fn().mockImplementation(
      async () =>
        await new Promise<void>((_resolve, reject) => {
          rejectExtend = reject;
        }),
    );
    const onSessionEnd = vi.fn();

    setup({ onSessionEnd, onSessionExtend });

    act(() => {
      fireEvent.click(screen.getByText('sessionTimeout.continueSession'));
    });

    // Countdown expires while extend is still in flight; should wait for extend to settle.
    act(() => {
      capturedOnIdle?.();
    });
    expect(onSessionEnd).not.toHaveBeenCalled();

    await act(async () => {
      rejectExtend(new Error('network error'));
      await Promise.resolve();
    });

    expect(onSessionEnd).toHaveBeenCalledOnce();
  });
});
