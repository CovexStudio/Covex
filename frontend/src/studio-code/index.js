// Public exports for the Studio Code tab. Studio should import from here.
export { default as CodeWorkspace } from './CodeWorkspace.jsx';
export { previewIframeProps, PREVIEW_SANDBOX, PREVIEW_CSP, buildSrcdoc, isOpaqueScriptSandbox } from './codeSandbox.js';
export {
  validateSdkMessage,
  fulfillSdkRequest,
  attachSdkHost,
  sdkRuntimeSource,
  SDK_FROM_IFRAME,
  SDK_FROM_PARENT,
  SDK_MAX_BYTES,
} from './covexSdk.js';
export {
  blankCode,
  parseCode,
  serializeCode,
  compileProject,
  transpileFile,
  addFile,
  setFile,
  renameFile,
  deleteFile,
  normalizePath,
  languageForPath,
} from './codeCompile.js';
