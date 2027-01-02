import type { TransactionalEmail, TransactionalEmailProvider } from "@rakazo/adapter-kit";
import { z } from "zod";

const settings = z.object({
  secretId: z.string().trim().min(1),
  secretKey: z.string().trim().min(1),
  region: z.string().trim().min(1),
  linkOrigin: z.string().refine((value) => {
    const url = URL.parse(value);
    return url?.protocol === "https:" && url.origin === value;
  }),
  accountCodeSubject: z.string().trim().min(1).max(255).optional(),
  templates: z.object({
    "account-code": z.number().int().positive().optional(),
    "verify-email": z.number().int().positive(),
    "reset-password": z.number().int().positive(),
  }),
});

const linkPrefixes = {
  "verify-email": "/api/auth/verify-email?",
  "reset-password": "/api/auth/reset-password/",
};

type Options = { tencentSesConfig?: string; from?: string; replyTo?: string };

export class TencentSesEmailProvider implements TransactionalEmailProvider {
  private readonly settings: z.infer<typeof settings>;
  private readonly from: string;
  private client?: ReturnType<TencentSesEmailProvider["loadClient"]>;

  constructor(private readonly options: Options) {
    try {
      this.settings = settings.parse(JSON.parse(options.tencentSesConfig ?? ""));
    } catch {
      throw new Error(
        "TENCENT_SES_CONFIG requires credentials, region, HTTPS link origin, and both account template IDs",
      );
    }
    if (!options.from?.trim()) throw new Error("EMAIL_FROM is required for Tencent SES");
    this.from = options.from;
  }

  describe() {
    return {
      id: "tencent-ses",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: {
        transactional: true,
        accountCodes: Boolean(this.settings.templates["account-code"]),
      },
    };
  }

  async send(message: TransactionalEmail): Promise<void> {
    const template = message.template;
    if (!template) throw new Error("Tencent SES requires an approved template for this email");
    const templateID = this.settings.templates[template.kind];
    if (!templateID) throw new Error("Tencent SES template is not configured for this email");
    const data =
      template.kind === "account-code" ? { code: template.code } : this.linkData(template);
    this.client ??= this.loadClient();
    const client = await this.client;
    const replyTo = message.replyTo ?? this.options.replyTo;
    try {
      const result = await client.SendEmail({
        FromEmailAddress: message.from ?? this.from,
        Destination: typeof message.to === "string" ? [message.to] : message.to,
        Cc: message.cc,
        ReplyToAddresses: replyTo,
        Subject:
          (template.kind === "account-code" ? this.settings.accountCodeSubject : undefined) ??
          message.subject,
        TriggerType: 1,
        Template: {
          TemplateID: templateID,
          TemplateData: JSON.stringify(data),
        },
      });
      if (result.MessageId) return;
    } catch (error) {
      // Vendor error messages may contain addresses or template data.
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === "string" && /^[A-Za-z.]{1,80}$/.test(code)) {
        throw new Error(`Tencent SES rejected the email (${code})`);
      }
    }
    throw new Error("Tencent SES did not confirm email acceptance");
  }

  private linkData(template: Extract<TransactionalEmail["template"], { url: string }>) {
    const url = URL.parse(template.url);
    if (url?.origin !== this.settings.linkOrigin || url.username || url.password) {
      throw new Error("Tencent SES account link must match the approved HTTPS origin");
    }
    const prefix = linkPrefixes[template.kind];
    const path = url.pathname + url.search;
    if (!path.startsWith(prefix) || path.length === prefix.length || url.hash) {
      throw new Error("Tencent SES account link must match the approved template route");
    }
    return { suffix: path.slice(prefix.length) };
  }

  private async loadClient() {
    const { ses } = await import("tencentcloud-sdk-nodejs-ses");
    const { region, secretId, secretKey } = this.settings;
    return new ses.v20201002.Client({
      region,
      credential: { secretId, secretKey },
      profile: { httpProfile: { reqTimeout: 10 } },
    });
  }
}
