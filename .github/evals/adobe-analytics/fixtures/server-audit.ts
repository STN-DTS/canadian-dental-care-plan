declare const logger: {
  emit(event: Record<string, unknown>): void;
};

export function recordApplicantLookup(clientNumber: string): void {
  logger.emit({
    severityText: 'INFO',
    severityNumber: 9,
    body: 'Applicant lookup succeeded',
    attributes: { clientNumber },
  });
}
