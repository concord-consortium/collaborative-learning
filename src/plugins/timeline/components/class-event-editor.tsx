import { observer } from "mobx-react-lite";
import React, { createContext, useContext, useEffect, useState } from "react";
import {
  changeClassEventType, ClassEditOutcome, ClassEventEditTarget, deleteClassEvent, describeEditStatus,
  setClassEventNotes
} from "../../../models/stores/seismic/class-event-edits";
import { IClassLabelContext } from "../../../models/stores/seismic/class-labels";
import { useTimelineContent } from "../hooks/use-timeline-content";

import "./class-event-editor.scss";

interface IProps {
  ctx: IClassLabelContext;
}

const kTimeFormat = "MM/dd HH:mm:ss";

/**
 * What the Timeline's class event edits write with: set by the tile only for the pane that may edit
 * class events, so the plot's add-by-dragging can tell whether it may write.
 */
export const ClassEventEditContext = createContext<IClassLabelContext | undefined>(undefined);
export const useClassEventEditContext = () => useContext(ClassEventEditContext);

/**
 * A plain editing bar for the class events on a Timeline: change the selected event's type, write its
 * notes or delete it, and switch on adding an event by dragging across the plot.
 */
export const ClassEventEditor = observer(function ClassEventEditor({ ctx }: IProps) {
  const content = useTimelineContent();
  const event = content.selectedEvent;
  const record = event ? content.classEventRecord(event) : undefined;
  const recordId = record ? (record.source === "model" ? record.eventId : record.labelId) : "";
  const recordNotes = record?.source === "class" ? record.notes : "";
  const saving = content.classEditStatus.state === "saving";

  const [notes, setNotes] = useState(recordNotes);
  useEffect(() => setNotes(recordNotes), [recordId, recordNotes]);

  const run = (edit: (target: ClassEventEditTarget) => Promise<ClassEditOutcome>) => {
    content.runClassEventEdit(ctx, edit, record);
  };

  const description = event && record
    ? `Event ${event.index + 1}: ${record.eventType}, ${event.windowStart.toUTC().toFormat(kTimeFormat)}`
      + `–${event.windowEnd.toUTC().toFormat(kTimeFormat)} UTC (${record.source === "model" ? "model" : "class"})`
    : "No event selected";

  return (
    <div className="class-event-editor">
      <div className="editor-row">
        <span className="selected-event">{description}</span>
        <span className="edit-status" role="status">{describeEditStatus(content.classEditStatus)}</span>
      </div>
      <div className="editor-row">
        <label>
          Type{" "}
          <select
            value={record?.eventType ?? ""}
            disabled={!record || saving}
            onChange={e => {
              const eventType = e.target.value;
              if (record) run(t => changeClassEventType(t, record, eventType));
            }}
          >
            {content.classEventTypes.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
        </label>
        <label>
          Notes{" "}
          <input type="text" value={notes} disabled={!record || saving} onChange={e => setNotes(e.target.value)} />
        </label>
        <button
          disabled={!record || saving || notes === recordNotes}
          onClick={() => record && run(t => setClassEventNotes(t, record, notes))}
        >
          Save notes
        </button>
        <button disabled={!record || saving} onClick={() => record && run(t => deleteClassEvent(t, record))}>
          Delete
        </button>
      </div>
      <div className="editor-row">
        <button
          aria-pressed={content.isAddingClassEvent}
          disabled={saving}
          onClick={() => content.setAddingClassEvent(!content.isAddingClassEvent)}
        >
          Add event
        </button>
        <label>
          New event type{" "}
          <select value={content.newClassEventType} onChange={e => content.setNewClassEventType(e.target.value)}>
            {content.classEventTypes.map(type => <option key={type} value={type}>{type}</option>)}
          </select>
        </label>
        {content.isAddingClassEvent && <span>Drag across the graph to add an event.</span>}
      </div>
    </div>
  );
});
