// Values shared by the Explorer right-click handler (shell/CloudVault.Shell.cs), its registration (build/installer.nsh)
// and the app that takes its requests. Contract v1: the list header and the --upload-list switch never change, since an
// old handler can stay loaded in Explorer until Explorer restarts.

/** CLSID of the installed handler (CloudVault.Shell.UploadDropTarget). */
export const HANDLER_CLSID = '{A845F44F-9CDA-4D69-8B0C-6458DC5C0072}'
/** CLSID of the test build (TEST_HANDLER, assembly CloudVault.Shell.Test); only ever registered for tests. */
export const TEST_HANDLER_CLSID = '{DCF1B229-F261-4662-A658-6CF91AE6FEE8}'
/** Verb key under HKCU\Software\Classes\AllFilesystemObjects\shell. */
export const VERB_KEY = 'CloudVault.Upload'
export const TEST_VERB_KEY = 'CloudVault.UploadTest'
/** The menu item's text (MUIVerb). */
export const MENU_TEXT = 'CloudVault로 구글 드라이브에 업로드'
/** First line of every list file. */
export const LIST_HEADER = 'cloudvault-upload-list v1'
/** The switch CloudVault.exe is started with: --upload-list "<list file>". */
export const UPLOAD_LIST_SWITCH = 'upload-list'
/** The list files' folder under the app's userData. */
export const INBOX_DIR = 'inbox'
/** Assembly and class of the handler (InprocServer32 Assembly and Class values). */
export const HANDLER_ASSEMBLY = 'CloudVault.Shell'
export const HANDLER_CLASS = 'CloudVault.Shell.UploadDropTarget'
