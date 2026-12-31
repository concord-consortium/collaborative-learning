import React from "react";
import { useCustomModal } from "../../../hooks/use-custom-modal";
import InfoIcon from "../../../assets/icons/info-icon.svg";
import "./timeline-info-button.scss";

const kModalTitle = "Using the Timeline";

function TimelineInfoContent() {
  return (
    <>
      <p>
        Zoom in and out with the Zoom In and Zoom Out buttons. Or click the graph to zoom in on that
        spot, and shift+click to zoom back out.
      </p>
      <p>
        Select an event by clicking its band or its number, or step through events with Prev and
        Next. A selected event is zoomed in on, and clicking inside it zooms in further. Delete it
        with the trash can on its corner or in the toolbar.
      </p>
      <p>
        Move sideways with the Pan Left and Pan Right buttons, or click+hold+drag the graph left or
        right.
      </p>
      <p>
        The Full Timeline below the graph shows the whole timeline at once. The shaded box marks the
        part you’re viewing above — drag it, or the gray bar beneath it, to move to a different part
        of the graph.
      </p>
      <p>
        Add a time marker with the Add Time Marker button, then click the graph where you want it.
        Press Escape, or the button again, if you change your mind.
      </p>
      <p>
        Move a marker by dragging its line or its label. Delete it with the × on its label, or
        click the line and press Delete or Backspace.
      </p>
    </>
  );
}

export function TimelineInfoButton() {
  const [showModal] = useCustomModal({
    className: "timeline-info-modal",
    title: kModalTitle,
    Icon: InfoIcon,
    Content: TimelineInfoContent,
    contentProps: {},
    focusElement: ".modal-button",
    describeContent: true,
    canCancel: true,
    buttons: [{ label: "OK" }],
    dataTestId: "timeline-info-modal"
  });

  return (
    <button type="button" className="timeline-info-button" aria-label={kModalTitle} aria-haspopup="dialog"
        onClick={() => showModal()}>
      <InfoIcon aria-hidden="true" />
    </button>
  );
}
