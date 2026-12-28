import { observer } from "mobx-react-lite";
import React, { useEffect, useState } from "react";
import { useStores } from "../../../hooks/use-stores";
import { isValidDateTime } from "../../../utilities/luxon-utils";
import { WaveformPanel } from "../../shared-seismogram/components/waveform-panel";
import { useTimelineContent } from "../hooks/use-timeline-content";
import { EventOverlay } from "./event-overlay";
import { FullTimeline } from "./full-timeline";
import { PendingEventOverlay } from "./pending-event-overlay";
import { TimeLabel } from "./time-label";
import { TimeMarkerOverlay } from "./time-marker-overlay";
import { TimelinePlot } from "./timeline-plot";

import "./timeline.scss";

export const Timeline = observer(function Timeline() {
  const { seismicQueryService } = useStores();
  const content = useTimelineContent();
  const [scaleUnits, setScaleUnits] = useState("");

  const { sharedSeismogram, dataStartTime, dataEndTime, viewStartTime, viewEndTime } = content;
  const stationData = sharedSeismogram?.station;
  const viewStartSeconds = (viewStartTime?.toSeconds() ?? 0);

  // Initialize view range when data becomes available,
  // and clamp view to stay within bounds if data range changes.
  useEffect(() => {
    if (!dataStartTime || !dataEndTime) return;
    if (!content.viewStartTime || !content.viewEndTime) {
      // First load: set view to full data range
      content.fitToData();
    } else {
      // Data range changed: clamp view to stay within bounds
      const viewStart = content.viewStartTime;
      const viewEnd = content.viewEndTime;
      const newStart = viewStart < dataStartTime ? dataStartTime : viewStart;
      const newEnd = viewEnd > dataEndTime ? dataEndTime : viewEnd;
      if (newStart >= newEnd) {
        content.fitToData();
      } else if (newStart !== viewStart || newEnd !== viewEnd) {
        content.setViewRange(newStart, newEnd);
      }
    }
  }, [content, dataStartTime, dataEndTime]);

  // Find scale units from station metadata
  useEffect(() => {
    if (!stationData) return;

    seismicQueryService.getMetadata(stationData, viewStartSeconds).then(metadata => {
      setScaleUnits(metadata?.scaleUnits ?? "");
    });
  }, [seismicQueryService, stationData, viewStartSeconds]);

  return (
    <div className="timeline-area">
      {sharedSeismogram && isValidDateTime(viewStartTime) && isValidDateTime(viewEndTime) ? (
        <>
          <div className="waveform-wrapper">
            <div className="scale-unit">{scaleUnits}</div>
            <TimelinePlot>
              <WaveformPanel
                mode="timeline"
                sharedSeismogram={sharedSeismogram}
                startTime={viewStartTime}
                endTime={viewEndTime}
              />
            </TimelinePlot>
            <EventOverlay />
            <TimeMarkerOverlay />
            <PendingEventOverlay />
          </div>
          <div className="timeline-range-row">
            <div className="range-date range-start">
              <TimeLabel time={viewStartTime} />
            </div>
            <div className="range-duration">{content.viewRangeDurationText ?? ""}</div>
            <div className="range-date range-end">
              <TimeLabel time={viewEndTime} />
            </div>
          </div>
          <FullTimeline />
        </>
      ) : <div className="waveform" />}
    </div>
  );
});
