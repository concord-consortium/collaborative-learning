import React, { useState } from "react";
import { observer } from "mobx-react";
import { uniq, orderBy } from "lodash";
import { ITileModel } from "../../../models/tiles/tile-model";
import { DataCardContentModelType } from "../data-card-content";
import { SortStack } from "./sort-stack";
import { useDndMonitor } from "@dnd-kit/core";

import "./sort-area.scss";

interface IProps {
  model: ITileModel;
}

/**
 * Gives a card the value of the stack it was dropped on. A read-only dataset's values can't be
 * changed this way.
 */
export const moveCardToStack = (
  content: DataCardContentModelType, caseId: string, attrId: string, stackValue: string
) => {
  if (content.dataSet.readOnly) return;
  content.setAttValue(caseId, attrId, stackValue);
};

export const DataCardSortArea: React.FC<IProps> = observer(function DataCardSortArea({ model }) {
  const content = model.content as DataCardContentModelType;
  const dataReadOnly = !!content.dataSet.readOnly;
  const sortById = content.selectedSortAttributeId;

  const attribute = sortById ? content.dataSet.attrFromID(sortById) : undefined;
  const allAttrValues = attribute?.strValues || [];
  const uniqueOrderedValues = orderBy(uniq(allAttrValues));
  // orderBy will put "" first, we want it last
  if (uniqueOrderedValues[0] === "") {
    uniqueOrderedValues.shift();
    uniqueOrderedValues.push("");
  }

  const [sortDragActive, setSortDragActive] = useState(false);

  useDndMonitor({
    onDragStart: (e) => {
      e.active.data.current?.sortDrag && setSortDragActive(true);
      if (e.active.data.current?.sortDrag) {
        document.body.style.cursor = "grabbing";
      }
    },
    onDragEnd: (e) => {
      if (e.active.data.current?.sortDrag) {
        const draggingId = e.active?.data?.current?.caseId;
        const attrId = e.active?.data?.current?.sortedByAttrId;
        const draggedToValue = e.over?.data?.current?.stackValue;
        if (draggedToValue !== undefined) {
          moveCardToStack(content, draggingId, attrId, draggedToValue);
        }
        setSortDragActive(false);
      }
      document.body.style.cursor = "default";
    }
  });

  return (
    <>
      {!dataReadOnly && <div className="help-text">Drag a card above another stack to update</div>}
      <div className="sort-area-grid">
        {uniqueOrderedValues.length > 0 && sortById &&
          uniqueOrderedValues.map((value, i) => {
            return (
              <SortStack
                key={`${sortById}-${value}`}
                id={`${sortById}-${value}`}
                model={model}
                stackValue={value}
                inAttributeId={sortById}
                draggingActive={sortDragActive}
              />
            );
          })
        }
      </div>
    </>
  );
});
