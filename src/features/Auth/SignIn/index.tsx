'use client';

import DevSeedSignIn from './DevSeedSignIn';
import { PasskeyUpgradeStep } from './PasskeyUpgradeStep';
import { SignInEmailSentStep } from './SignInEmailSentStep';
import { SignInEmailStep } from './SignInEmailStep';
import { SignInPasswordStep } from './SignInPasswordStep';
import { useSignIn } from './useSignIn';

const SignIn = () => {
  const {
    agreementChecked,
    continueWithAgreement,
    disableEmailPassword,
    email,
    form,
    handleBackFromSent,
    handleBackToEmail,
    handleForgotPassword,
    handleGoToSignup,
    handleResendEmail,
    handleSocialSignIn,
    isSocialOnly,
    lastAuthProvider,
    loading,
    oAuthSSOProviders,
    passkeySignIn,
    sendError,
    sending,
    sessionExpired,
    sentInfo,
    serverConfigInit,
    setAgreementChecked,
    socialErrorProvider,
    socialLoading,
    step,
  } = useSignIn();

  if (step === 'emailSent' && sentInfo)
    return (
      <SignInEmailSentStep
        email={sentInfo.email}
        sendError={sendError}
        sending={sending}
        type={sentInfo.type}
        onBack={handleBackFromSent}
        onResend={handleResendEmail}
      />
    );

  if (step === 'passkeyUpgrade')
    return (
      <PasskeyUpgradeStep
        creating={passkeySignIn.creatingPasskey}
        error={passkeySignIn.createPasskeyError}
        replacesOld={passkeySignIn.replacesLegacyPasskey}
        onCreate={passkeySignIn.handleCreatePasskey}
        onSkip={passkeySignIn.handleSkipCreatePasskey}
      />
    );

  if (step === 'password')
    return (
      <SignInPasswordStep
        email={email}
        forgotLoading={sending}
        form={form as any}
        loading={loading}
        sendError={sendError}
        onBackToEmail={handleBackToEmail}
        onForgotPassword={handleForgotPassword}
      />
    );

  return (
    <>
      <SignInEmailStep
        agreementChecked={agreementChecked}
        continueWithAgreement={continueWithAgreement}
        disableEmailPassword={disableEmailPassword}
        email={email}
        form={form as any}
        isSocialOnly={isSocialOnly}
        lastAuthProvider={lastAuthProvider}
        loading={loading}
        oAuthSSOProviders={oAuthSSOProviders}
        passkeyError={passkeySignIn.passkeyError}
        passkeyLoading={passkeySignIn.passkeyLoading}
        sendError={sendError}
        serverConfigInit={serverConfigInit}
        sessionExpired={sessionExpired}
        setAgreementChecked={setAgreementChecked}
        showLegacyPasskey={passkeySignIn.showLegacyPasskey}
        showPasskey={passkeySignIn.showPasskey}
        socialErrorProvider={socialErrorProvider}
        socialLoading={socialLoading}
        onGoToSignup={handleGoToSignup}
        onPasskeySignIn={passkeySignIn.handlePasskeySignIn}
        onResetEmail={handleBackToEmail}
        onSetPassword={handleForgotPassword}
        onSocialSignIn={handleSocialSignIn}
      />
      <DevSeedSignIn />
    </>
  );
};

export default SignIn;
