import { BRANDING_NAME, COPYRIGHT_FULL } from '@lobechat/business-const';

import { getEmailSupportHtml, getEmailSupportText } from '@/libs/email/support';

import { getEmailBrandMarkHtml } from './brand';

export type ExistingAccountEmailLocale = 'en-US' | 'zh-CN';

const getCopy = (locale: ExistingAccountEmailLocale) => {
  if (locale === 'zh-CN') {
    return {
      button: '前往登录',
      fallback: '按钮无法点击？复制下面的链接到浏览器打开：',
      ignore: '如果这次注册不是你本人操作，可以忽略这封邮件，你的账号不会有任何变化。',
      intro: `有人刚刚尝试用这个邮箱注册 ${BRANDING_NAME}，但这个邮箱已经注册过账号了，请直接登录。`,
      resetPassword:
        '忘记密码？在登录页输入这个邮箱，点击「忘记密码」即可重置。之前用 Google、GitHub 等方式登录的，也可以继续用原来的方式登录。',
      subject: `这个邮箱已注册 ${BRANDING_NAME}`,
      subtitle: '你已经有账号了，无需重新注册。',
      title: '这个邮箱已注册',
      unverified:
        '这个邮箱还没有完成验证。登录时我们会发送新的验证邮件；如果没收到，可以在验证页点击「重新发送」。',
    };
  }

  return {
    button: 'Sign In',
    fallback: 'Trouble clicking the button? Copy and paste the URL below:',
    ignore:
      'If you did not try to sign up, you can ignore this email. Nothing about your account has changed.',
    intro: `Someone just tried to sign up for ${BRANDING_NAME} with this email, but it already has an account. Please sign in instead.`,
    resetPassword:
      'Forgot your password? Enter this email on the sign-in page and choose "Forgot password" to reset it. If you signed up with Google, GitHub or another provider, you can keep signing in that way.',
    subject: `This Email Is Already Registered - ${BRANDING_NAME}`,
    subtitle: 'You already have an account, no need to sign up again.',
    title: 'This email is already registered',
    unverified:
      'This email has not been verified yet. Signing in sends a new verification email; if it does not arrive, choose "Resend" on the verification page.',
  };
};

/**
 * Sent when someone signs up with an email that already has an account. The sign-up page
 * itself shows the usual "verification email sent" screen so it never reveals whether an
 * email is registered; this email is how the real owner learns they should sign in instead.
 */
export const getExistingAccountEmailTemplate = (params: {
  /** Whether the existing account has verified its email. */
  emailVerified: boolean;
  locale: ExistingAccountEmailLocale;
  /** Sign-in page URL, prefilled with the email. */
  signInUrl: string;
}) => {
  const { emailVerified, locale, signInUrl } = params;
  const copy = getCopy(locale);
  const unverified = emailVerified ? '' : copy.unverified;

  return {
    html: `
<!DOCTYPE html>
<html lang="${locale === 'zh-CN' ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${copy.title}</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f4f4f5; color: #1a1a1a;">
  <!-- Container -->
  <div style="max-width: 600px; margin: 0 auto; padding: 40px 20px;">

    <!-- Logo -->
    <div style="text-align: center; margin-bottom: 32px;">
      <div style="display: inline-flex; align-items: center; justify-content: center; background-color: #ffffff; border-radius: 12px; padding: 8px 16px; box-shadow: 0 2px 8px rgba(0,0,0,0.04);">
        ${getEmailBrandMarkHtml()}
        <span style="font-size: 18px; font-weight: 700; color: #000000; letter-spacing: -0.5px;">${BRANDING_NAME}</span>
      </div>
    </div>

    <!-- Card -->
    <div style="background: #ffffff; border-radius: 20px; padding: 40px; box-shadow: 0 8px 30px rgba(0,0,0,0.04); border: 1px solid rgba(0,0,0,0.02);">

      <!-- Header -->
      <div style="text-align: center; margin-bottom: 32px;">
        <h1 style="color: #111827; font-size: 24px; font-weight: 700; margin: 0 0 12px 0; letter-spacing: -0.5px;">
          ${copy.title}
        </h1>
        <p style="color: #6b7280; font-size: 16px; margin: 0; line-height: 1.5;">
          ${copy.subtitle}
        </p>
      </div>

      <!-- Content -->
      <div style="color: #374151; font-size: 16px; line-height: 1.6;">
        <p style="margin: 0 0 24px 0; text-align: center;">
          ${copy.intro}
        </p>

        <!-- Button -->
        <div style="text-align: center; margin: 32px 0;">
          <a href="${signInUrl}" target="_blank"
             style="display: inline-block; background-color: #000000; color: #ffffff; text-decoration: none; padding: 16px 36px; border-radius: 14px; font-weight: 600; font-size: 16px; transition: all 0.2s ease; box-shadow: 0 4px 12px rgba(0,0,0,0.15);">
            ${copy.button}
          </a>
        </div>

        <p style="margin: 0 0 16px 0; color: #4b5563; font-size: 14px; text-align: center;">
          ${copy.resetPassword}
        </p>
${
  unverified
    ? `
        <p style="margin: 0 0 24px 0; color: #4b5563; font-size: 14px; text-align: center;">
          ${unverified}
        </p>
`
    : ''
}
        <!-- Security Note -->
        <div style="background-color: #f9fafb; border-radius: 12px; padding: 16px; margin-bottom: 24px; border: 1px solid #f3f4f6;">
          <p style="color: #6b7280; font-size: 13px; margin: 0; text-align: center; line-height: 1.5;">
            🔒 ${copy.ignore}
          </p>
        </div>
      </div>

      <!-- Divider -->
      <div style="border-top: 1px solid #e5e7eb; margin: 32px 0;"></div>

      <!-- Fallback Link -->
      <div style="text-align: center;">
        <p style="color: #9ca3af; font-size: 13px; margin: 0 0 8px 0;">
          ${copy.fallback}
        </p>
        <a href="${signInUrl}" style="color: #2563eb; font-size: 13px; text-decoration: none; word-break: break-all; display: block; line-height: 1.4;">
          ${signInUrl}
        </a>
      </div>
    </div>

    <!-- Footer -->
    <div style="text-align: center; margin-top: 32px;">
      <p style="font-size: 13px; margin: 0 0 8px 0;">
        ${getEmailSupportHtml()}
      </p>
      <p style="color: #a1a1aa; font-size: 13px; margin: 0;">
        ${COPYRIGHT_FULL}
      </p>
    </div>
  </div>
</body>
</html>
    `,
    subject: copy.subject,
    text: [
      copy.intro,
      `${copy.button}: ${signInUrl}`,
      copy.resetPassword,
      unverified,
      copy.ignore,
      getEmailSupportText(),
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
};
