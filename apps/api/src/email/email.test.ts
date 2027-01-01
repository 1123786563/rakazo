import { describe, expect, it } from "vitest";
import { configuredEmailProvider } from "./email.js";

const smtp = { smtpUrl: "smtps://smtp.example.test", emailFrom: "hello@example.test" };

describe("configuredEmailProvider", () => {
  it("keeps email optional and existing SMTP configurations working", () => {
    expect(configuredEmailProvider({ smtpUrl: undefined, emailFrom: undefined })).toBeUndefined();
    expect(configuredEmailProvider(smtp)?.describe().id).toBe("smtp");
    expect(configuredEmailProvider({ ...smtp, emailProvider: "none" })).toBeUndefined();
  });

  it("selects the Resend API explicitly even with old SMTP settings present", () => {
    expect(
      configuredEmailProvider({
        ...smtp,
        emailProvider: "resend",
        emailApiKey: "fake-key",
      })?.describe().id,
    ).toBe("resend");
  });

  it("selects Tencent SES explicitly and rejects missing template configuration", () => {
    const env = { ...smtp, emailProvider: "tencent-ses" };
    expect(() => configuredEmailProvider(env)).toThrow("TENCENT_SES_CONFIG");
    expect(
      configuredEmailProvider({
        ...env,
        tencentSesConfig: JSON.stringify({
          secretId: "test-id",
          secretKey: "test-key",
          region: "ap-guangzhou",
          linkOrigin: "https://app.example.test",
          templates: { "verify-email": 1, "reset-password": 2 },
        }),
      })?.describe().id,
    ).toBe("tencent-ses");
  });

  it("rejects unknown or incomplete configurations instead of disabling recovery silently", () => {
    expect(() => configuredEmailProvider({ ...smtp, emailProvider: "typo" })).toThrow(
      "EMAIL_PROVIDER",
    );
    expect(() => configuredEmailProvider({ ...smtp, emailProvider: "resend" })).toThrow(
      "EMAIL_API_KEY",
    );
    expect(() =>
      configuredEmailProvider({ smtpUrl: undefined, emailFrom: undefined, emailProvider: "smtp" }),
    ).toThrow("SMTP_URL");
  });
});
