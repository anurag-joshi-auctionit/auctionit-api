function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildRaStageInviteSubject(stageLabel: string): string {
  return `Invitation to participate in ${stageLabel}`;
}

export function buildRaStageInviteHtml(companyName: string, stageLabel: string): string {
  return `
    <p>Dear ${escapeHtml(companyName)},</p>
    <p>You have been invited to participate in the <strong>${escapeHtml(stageLabel)}</strong> stage of a sourcing process on AuctionIT.</p>
    <p>Please log in to the bidder portal to view the questions and submit your response.</p>
  `.trim();
}

export function buildRaStageReopenSubject(stageLabel: string): string {
  return `Your ${stageLabel} submission has been reopened`;
}

export function buildRaStageReopenHtml(
  companyName: string,
  stageLabel: string,
  reason: string,
  deadlineText: string,
): string {
  return `
    <p>Dear ${escapeHtml(companyName)},</p>
    <p>Your <strong>${escapeHtml(stageLabel)}</strong> submission has been reopened by the administrator so you can update it.</p>
    <p><strong>Reason:</strong> ${escapeHtml(reason)}</p>
    <p>Please log in to the bidder portal and resubmit by <strong>${escapeHtml(deadlineText)}</strong>. If you do not resubmit by then, your previous submission will stand.</p>
  `.trim();
}
