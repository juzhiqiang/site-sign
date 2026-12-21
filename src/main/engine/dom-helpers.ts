export {
  inspectPage,
  inspectPageWithCf,
  isActionTargetMounted,
  startTransientTextObserver,
  type PageInspectionResult
} from './dom-inspect'
export {
  clickBySelectorOrText,
  extractNewApiUserIdFromWindow,
  extractTextFromSelector,
  fillSingleInput
} from './dom-actions'
export {
  checkTermsAgreementsIfPresent,
  clickLoginModalTrigger,
  detectOAuthProviderError,
  fillPasswordLoginForm,
  hasVisibleLoginTrigger,
  inspectOAuthDiagnostics,
  submitLoginForm,
  tryAutoApproveOAuthConsent
} from './dom-auth'
export { executePageContextFetch, withRequestDeadline } from './page-fetch'
