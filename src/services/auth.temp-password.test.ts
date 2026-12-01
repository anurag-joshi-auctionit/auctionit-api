import { beforeEach, describe, expect, it, vi } from "vitest";

const { selectMock, updateMock, transactionMock, sendMailMock } = vi.hoisted(
  () => ({
    selectMock: vi.fn(),
    updateMock: vi.fn(),
    transactionMock: vi.fn(),
    sendMailMock: vi.fn(),
  }),
);

vi.mock("../db/index.js", () => ({
  db: {
    select: (...a: unknown[]) => selectMock(...a),
    update: (...a: unknown[]) => updateMock(...a),
    transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));
vi.mock("../lib/email.js", () => ({ sendMail: sendMailMock }));
vi.mock("../lib/sms.js", () => ({ sendSms: vi.fn() }));

const { AuthError, authService } = await import("./auth.service.js");
const { verifyPassword } = await import("../auth/hash.js");
const { generateTemporaryPassword } = await import(
  "../lib/auth/password-rules.js"
);

const role = { id: 1, code: "admin", name: "Admin", isAdmin: true };
const user = {
  id: 8631,
  userLoginName: "anurag123",
  name: "Anurag Joshi",
  emailId: "anurag@example.test",
  phoneNumber: "+919311334992",
  password: "$2a$10$ORIGINALHASHORIGINALHASHORIGINALHASHORIGINALHASHxx",
  passwordAlgo: "bcrypt",
  passwordChanged: true,
  isActive: true,
};

/** `select(...).from().innerJoin().where().limit()` resolving to `rows`. */
function mockSelect(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  for (const m of ["from", "where", "innerJoin", "leftJoin", "orderBy"]) {
    chain[m] = vi.fn(() => chain);
  }
  chain.limit = vi.fn(async () => rows);
  selectMock.mockReturnValueOnce(chain);
}

/** Records every `.set()` payload written through the executor. */
function recordingUpdater(sink: Record<string, unknown>[]) {
  return () => {
    const chain = {
      set: vi.fn((payload: Record<string, unknown>) => {
        sink.push(payload);
        return chain;
      }),
      where: vi.fn(async () => undefined),
    };
    return chain;
  };
}

describe("admin password reset — delivery and rotation are atomic", () => {
  let txWrites: Record<string, unknown>[];

  beforeEach(() => {
    selectMock.mockReset();
    updateMock.mockReset();
    transactionMock.mockReset();
    sendMailMock.mockReset();

    txWrites = [];
    updateMock.mockImplementation(recordingUpdater([]));
    // Mirror real semantics: the callback's rejection propagates, which is what
    // makes Postgres roll the UPDATE back.
    transactionMock.mockImplementation(
      async (cb: (tx: unknown) => Promise<void>) =>
        cb({ update: recordingUpdater(txWrites) }),
    );
  });

  it("rolls the password back when the email cannot be sent", async () => {
    mockSelect([{ user: { ...user }, role }]);
    sendMailMock.mockRejectedValueOnce(new Error("ETIMEDOUT"));

    const err = await authService
      .issueTemporaryPasswordAndEmail(user.id, 1, "admin_reset")
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AuthError);
    expect((err as InstanceType<typeof AuthError>).code).toBe(
      "otp_delivery_failed",
    );
    // The rotation was issued on the transaction executor, and the callback
    // rejected — so nothing is committed.
    expect(txWrites).toHaveLength(1);
    expect(txWrites[0]).toMatchObject({ passwordChanged: false });
    await expect(transactionMock.mock.results[0]!.value).rejects.toThrow();
  });

  it("never opens a transaction when the user has no email on file", async () => {
    mockSelect([{ user: { ...user, emailId: null }, role }]);

    const err = await authService
      .issueTemporaryPasswordAndEmail(user.id, 1, "admin_reset")
      .catch((e: unknown) => e);

    expect((err as InstanceType<typeof AuthError>).code).toBe(
      "otp_missing_email",
    );
    expect(transactionMock).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("emails the exact plaintext that was hashed into the row", async () => {
    mockSelect([{ user: { ...user }, role }]);
    sendMailMock.mockResolvedValueOnce({ provider: "smtp", messageId: "1" });

    await authService.issueTemporaryPasswordAndEmail(
      user.id,
      1,
      "admin_reset",
    );

    const html = sendMailMock.mock.calls[0]![0].html as string;
    const emailed = /Temporary password:<\/strong>\s*([^<\s]+)/.exec(html)?.[1];
    expect(emailed).toBeTruthy();

    const stored = txWrites[0]! as { password: string; passwordAlgo: string };
    await expect(
      verifyPassword(emailed!, stored.password, "bcrypt"),
    ).resolves.toBe(true);
    expect(stored.passwordAlgo).toBe("bcrypt");
  });
});

describe("generated temporary passwords are safe to put in HTML email", () => {
  it("never contains '&', which would be escaped to '&amp;'", () => {
    for (let i = 0; i < 2_000; i++) {
      expect(generateTemporaryPassword()).not.toContain("&");
    }
  });

  it("still satisfies the complexity rule", async () => {
    const { PASSWORD_COMPLEXITY_REGEX } = await import(
      "../lib/auth/password-rules.js"
    );
    for (let i = 0; i < 500; i++) {
      expect(generateTemporaryPassword()).toMatch(PASSWORD_COMPLEXITY_REGEX);
    }
  });
});
