import { useCallback, useEffect, useRef, useState } from 'react';

import { useFetchers, useLocation, useNavigation } from 'react-router';

import { useTranslation } from 'react-i18next';
import type { IIdleTimerProps } from 'react-idle-timer';
import { useIdleTimer } from 'react-idle-timer';

import { Button } from '~/components/buttons';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '~/components/dialog';
import type { CustomClickAnalyticsArea } from '~/constants/adobe-analytics';

export interface SessionTimeoutProps extends Required<Pick<IIdleTimerProps, 'promptBeforeIdle' | 'timeout'>> {
  /**
   * Adobe Analytics area prefix for session timeout dialog click events
   * (for example `'CDCP Online Application Form'` or `'CDCP Applicant Profile-Protected'`).
   */
  analyticsArea: CustomClickAnalyticsArea;

  /**
   * Function to call when the session end is triggered.
   */
  onSessionEnd: () => Promise<void> | void;

  /**
   * Function to call when the session extend is triggered.
   * Return `false` to prevent resetting the client idle timer (for example when redirecting on `401`).
   */
  onSessionExtend: () => Promise<boolean | void> | boolean | void;
}

/**
 * SessionTimeout component to handle user session timeout prompts.
 * This component uses the `react-IdleTimer` library to manage idle time and prompt the user
 * before the session expires. It integrates with Remix's to activate the IdleTimer on route changes,
 * fetcher submissions, and form submissions.
 */
const SessionTimeout = ({ analyticsArea, promptBeforeIdle, timeout, onSessionEnd, onSessionExtend }: SessionTimeoutProps) => {
  const { t } = useTranslation('gcweb');
  const isExtendingRef = useRef(false);
  const idleTriggeredDuringExtendRef = useRef(false);

  const { activate, isPrompted, getRemainingTime } = useIdleTimer({
    // Disable default event listeners; The IdleTimer should only activate during route navigation and form
    // submissions, as these actions will interact with the session and extend its lifespan.
    events: [],
    onIdle: () => {
      if (isExtendingRef.current) {
        idleTriggeredDuringExtendRef.current = true;
        return;
      }

      // Trigger the session end function when the user becomes idle.
      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      endSession();
    },
    promptBeforeIdle,
    timeout,
  });

  const formatRemainingTime = useCallback(() => {
    const remainingTime = getRemainingTime();
    const minutes = Math.floor(remainingTime / 60_000);
    const seconds = Math.floor((remainingTime % 60_000) / 1000);
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  }, [getRemainingTime]);

  // Initialize with the current remaining time so the first render is correct without setting state in an effect.
  const [timeRemaining, setTimeRemaining] = useState(formatRemainingTime);

  // Track the current location and its key for detecting navigation changes.
  const location = useLocation();
  const locationKey = location.key;

  useEffect(() => {
    // Activate the IdleTimer whenever the location changes (indicating a route navigation).
    activate();
  }, [locationKey, activate]);

  // Track fetcher states to activate the IdleTimer during submissions.
  const fetchers = useFetchers();
  const fetcherSubmitting = fetchers.some(({ state }) => state === 'submitting');

  useEffect(() => {
    // Activate the IdleTimer if any fetcher is submitting.
    if (fetcherSubmitting) {
      activate();
    }
  }, [fetcherSubmitting, activate]);

  // Track Remix's <Form> submission state to activate the IdleTimer during <Form> submissions.
  const navigation = useNavigation();
  const formSubmitting = navigation.state === 'submitting';

  useEffect(() => {
    // Activate the IdleTimer if a <Form> is submitting.
    if (formSubmitting) {
      activate();
    }
  }, [formSubmitting, activate]);

  /**
   * Function to end the session.
   */
  async function endSession() {
    await onSessionEnd();
  }

  /**
   * Function to extend the session.
   */
  async function extendSession() {
    if (isExtendingRef.current) {
      return;
    }

    isExtendingRef.current = true;
    let shouldEndAfterFailure = false;

    try {
      const extended = await onSessionExtend();

      if (extended !== false) {
        activate();
      }
    } catch {
      shouldEndAfterFailure = idleTriggeredDuringExtendRef.current;
    } finally {
      isExtendingRef.current = false;
      idleTriggeredDuringExtendRef.current = false;
    }

    if (shouldEndAfterFailure) {
      await endSession();
    }
  }

  /**
   * Handler for when the dialog open state changes.
   * If the dialog is closed, the session is extended.
   */
  async function handleOnDialogOpenChange(open: boolean) {
    if (!open) {
      await extendSession();
    }
  }

  /**
   * Handler for when the "End Session" button is clicked.
   */
  async function handleOnEndSessionButtonClick() {
    await endSession();
  }

  /**
   * Handler for when the "Continue Session" button is clicked.
   */
  async function handleOnExtendSessionButtonClick() {
    await extendSession();
  }

  useEffect(() => {
    const interval = setInterval(() => {
      setTimeRemaining(formatRemainingTime());
    }, 1000);

    return () => {
      clearInterval(interval);
    };
  }, [formatRemainingTime]);

  return (
    <Dialog open={isPrompted()} onOpenChange={handleOnDialogOpenChange}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(($) => $.sessionTimeout.header)}</DialogTitle>
        </DialogHeader>
        {t(($) => $.sessionTimeout.description, { timeRemaining })}
        <DialogFooter>
          <Button id="end-session-button" variant="secondary" size="sm" onClick={handleOnEndSessionButtonClick} data-gc-analytics-customclick={`ESDC-EDSC:${analyticsArea}:End session now click`}>
            {t(($) => $.sessionTimeout.endSession)}
          </Button>
          <Button id="continue-session-button" variant="primary" size="sm" onClick={handleOnExtendSessionButtonClick} data-gc-analytics-customclick={`ESDC-EDSC:${analyticsArea}:Continue session click`}>
            {t(($) => $.sessionTimeout.continueSession)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default SessionTimeout;
