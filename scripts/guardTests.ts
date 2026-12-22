// Test files that npm run test:affected runs every time.
//
// `vitest run --since-last-run` picks a test again only when a file it loaded
// (imported) changed. These tests read the repo's files as text with fs
// instead: source files for the principle guards (auditCoverage, noContextClear,
// harnessBoundary, …), docs, personas and fixtures. Vitest doesn't record those
// reads, so an edit that breaks a guard wouldn't select it; listing them here
// makes them run anyway. They only read text, so the whole list takes seconds.
//
// A test file that reads repo files with fs belongs here;
// backend/__tests__/guardTestsListed.test.ts fails when one is missing.
export const guardTests = [
  "backend/__tests__/agentsSize.test.ts",
  "backend/__tests__/auditCoverage.test.ts",
  "backend/__tests__/browserWrapperOnly.test.ts",
  "backend/__tests__/checkScript.test.ts",
  "backend/__tests__/dataDir.test.ts",
  "backend/__tests__/dataNames.test.ts",
  "backend/__tests__/dataNamesOnlyInOnePlace.test.ts",
  "backend/__tests__/gitHooks.test.ts",
  "backend/__tests__/gitLoadGuards.test.ts",
  "backend/__tests__/gitWrapperOnly.test.ts",
  "backend/__tests__/guardTestsListed.test.ts",
  "backend/__tests__/recoveryNeverReadsAudit.test.ts",
  "backend/__tests__/shellWrapperOnly.test.ts",
  "backend/__tests__/todoHeadingsMatchHandoff.test.ts",
  "backend/__tests__/unitTestsNoRealGit.test.ts",
  "frontend/__tests__/appName.test.ts",
  "frontend/__tests__/connectionProblem.test.ts",
  "frontend/__tests__/contextMeterAlwaysShown.test.ts",
  "frontend/__tests__/errorBannersSayHowTheyEnd.test.ts",
  "frontend/__tests__/evalFixtureLoop.test.ts",
  "frontend/__tests__/evalScenario.test.ts",
  "frontend/__tests__/evalScoring.test.ts",
  "frontend/__tests__/evalSummaryScoring.test.ts",
  "frontend/__tests__/folderNotice.test.ts",
  "frontend/__tests__/handPickedText.test.ts",
  "frontend/__tests__/modelListOnlyFillsMenu.test.ts",
  "frontend/__tests__/modelNotListed.test.ts",
  "frontend/__tests__/noAlertActionProp.test.ts",
  "frontend/__tests__/noContextClear.test.ts",
  "frontend/__tests__/noSessionRefs.test.ts",
  "frontend/__tests__/reasoningNeverChatText.test.ts",
  "frontend/__tests__/stepCompactionLine.test.ts",
  "frontend/__tests__/stepVerdictHidden.test.ts",
  "frontend/__tests__/toolCallIconCoverage.test.ts",
  "frontend/__tests__/verifyButton.test.ts",
  "frontend/__tests__/workRefreshGuards.test.ts",
  "frontend/__tests__/worktreeStatusMoments.test.ts",
  "shared/__tests__/choiceEntries.test.ts",
  "shared/__tests__/harnessBoundary.test.ts",
  "shared/__tests__/layerImports.test.ts",
  "shared/harness/__tests__/noTextVerdicts.test.ts",
  "shared/harness/__tests__/planReports.test.ts",
  "shared/harness/__tests__/promptText.snapshot.test.ts",
];
