import { emitLogEvent } from "@concord-consortium/log-monitor";
import { IStores } from "../models/stores/stores";
import { urlParams } from "../utilities/url-params";
import { Logger, LogMessage } from "./logger";

function setPageTitle(stores: IStores) {
  const { appConfig, showDemoCreator, unit, problem } = stores;
  const pageTitleTemplate = appConfig && appConfig.pageTitle;
  let pageTitle;
  if (pageTitleTemplate) {
    pageTitle = pageTitleTemplate
                  .replace("%unitTitle%", unit && unit.fullTitle || "")
                  .replace("%problemTitle%", problem && problem.fullTitle || "");
  }
  document.title = showDemoCreator
                    ? `CLUE: Demo Creator`
                    : (pageTitle || document.title);
}

function initRollbar(stores: IStores, problemId: string) {
  const {user, unit, gitInfo} = stores;
  const portal = user.portal ?? "unauthenticated";
  if (typeof (window as any).Rollbar !== "undefined") {
    const _Rollbar = (window as any).Rollbar;
    if (_Rollbar.configure) {
      const config = {
        maxItems: 100,
        stackTraceLimit: 50,
        payload: {
          class: user.classHash,
          context: `${unit.code} ${problemId}`,
          offering: user.offeringId,
          person: {
            id: `${user.id}@${portal}`
          },
          problemId: problemId || "",
          problem: stores.problem.title,
          role: user.type,
          unit: unit.title,
          code_version: gitInfo?.gitSha,
          version_tag: gitInfo?.tag
        }
      };
      _Rollbar.configure(config);
    }
  }
}

/**
 * Files an error occurrence with Rollbar for a failure the app handles rather than throws.
 *
 * The snippet only captures what goes uncaught, and the log listener in `problemLoaded` files every
 * CLUE log event as `info` -- a breadcrumb on one person's trail, not something that can be searched
 * or alerted on. A failure a student is being shown has to be findable without already knowing whose
 * session to look at.
 */
export function reportErrorToRollbar(error: unknown, payload?: Record<string, unknown>) {
  const _Rollbar = (window as any).Rollbar;
  if (typeof _Rollbar?.error !== "function") return;
  _Rollbar.error(error instanceof Error ? error : String(error), payload);
}

export function problemLoaded(stores: IStores, problemId: string) {
  setPageTitle(stores);
  initRollbar(stores, problemId);

  // The logger will only be enabled if the appMode is "authed", or DEBUG_LOGGER is true
  Logger.initializeLogger(stores, { investigation: stores.investigation.title, problem: stores.problem.title });

  // Send event logs to rollbar as well
  Logger.Instance?.registerLogListener((logMessage) => {
    (window as any).Rollbar?.captureEvent(logMessage, 'info');
  });

  // Forward log events to the log monitor sidebar when enabled
  if (urlParams.logMonitor) {
    Logger.Instance?.registerLogListener((logMessage: LogMessage) => {
      const { event, ...data } = logMessage;
      emitLogEvent({ event, data, timestamp: Date.now() });
    });
  }
}
