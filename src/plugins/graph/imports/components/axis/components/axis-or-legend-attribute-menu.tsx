import { Menu, MenuItem, MenuList, MenuButton, MenuDivider, Portal } from "@chakra-ui/react";
import React, { CSSProperties, useEffect, useRef, useState } from "react";
import classNames from "classnames";

import t from "../../../utilities/translation/translate";
import {GraphPlace, isVertical} from "../../axis-graph-shared";
import { graphPlaceToAttrRole } from "../../../../graph-types";
import { useDataConfigurationContext } from "../../../../hooks/use-data-configuration-context";
import { IUseDraggableAttribute, useDraggableAttribute } from "../../../hooks/use-drag-drop";
import { useInstanceIdContext } from "../../../hooks/use-instance-id-context";
import { useOutsidePointerDown } from "../../../hooks/use-outside-pointer-down";
import { useOverlayBounds } from "../../../hooks/use-overlay-bounds";
import { AttributeType } from "../../../../../../models/data/attribute";
import { IDataSet } from "../../../../../../models/data/data-set";
import { isSetAttributeNameAction } from "../../../../../../models/data/data-set-actions";
import { useGraphSettingsContext } from "../../../../hooks/use-graph-settings-context";
import { useReadOnlyContext } from "../../../../../../components/document/read-only-context";

import DropdownCaretIcon from "../../../../assets/dropdown-caret.svg";

interface IProps {
  hideRemoveOption?: boolean;
  place: GraphPlace;
  attributeId?: string;
  // element to be mirrored. If null, a styled button will be created.
  target: SVGGElement | HTMLElement | null;
  // element to be used for positioning/portal-ing the button that triggers the menu
  parent: HTMLElement | null;
  // element to be used for portal-ing the popup menu list
  portal: HTMLElement | null;
  onChangeAttribute: (place: GraphPlace, dataSet: IDataSet, attrId: string, oldAttrId?: string) => void;
  onRemoveAttribute: (place: GraphPlace, attrId: string) => void;
  onTreatAttributeAs: (place: GraphPlace, attrId: string, treatAs: AttributeType) => void;
  highlighted?: boolean;
  // If the target is set to null, a circle of this color will be drawn on the styled button
  pointColor?: string;
}

const removeAttrItemLabelKeys: Record<string, string> = {
  "x": "DG.DataDisplayMenu.removeAttribute_x",
  "y": "DG.DataDisplayMenu.removeAttribute_y",
  "rightNumeric": "DG.DataDisplayMenu.removeAttribute_y2",
  "legend": "DG.DataDisplayMenu.removeAttribute_legend",
  "topSplit": "DG.DataDisplayMenu.removeAttribute_top",
  "rightSplit": "DG.DataDisplayMenu.removeAttribute_right"
};

export const AxisOrLegendAttributeMenu = ({
  hideRemoveOption, place, attributeId, target, parent, portal, onChangeAttribute, onRemoveAttribute,
  onTreatAttributeAs, highlighted, pointColor
}: IProps) => {
  const dataConfig = useDataConfigurationContext();
  const data = dataConfig?.dataset;
  const yAttributesPlotted = dataConfig?.yAttributeDescriptions.map((a)=>a.attributeID);

  const role = graphPlaceToAttrRole[place];
  const attrId = attributeId || dataConfig?.attributeID(role) || '';
  const instanceId = useInstanceIdContext();
  const attribute = attrId ? data?.attrFromID(attrId) : null;
  const [labelText, setLabelText] = useState(attribute?.name);
  const removeAttrItemLabel = t(removeAttrItemLabelKeys[role], {vars: [attribute?.name]});
  const treatAs = dataConfig?.attributeTypeForID(attrId) === "numeric" ? "categorical" : "numeric";
  const parentRef = useRef(parent);
  parentRef.current = parent;
  const portalRef = useRef(portal);
  portalRef.current = portal;
  const menuListRef = useRef<HTMLDivElement>(null);
  const { disableAttributeDnD }  = useGraphSettingsContext();
  const onCloseRef = useRef<() => void>();
  const overlayBounds = useOverlayBounds({ target, portal: parent });
  const overlayStyle: CSSProperties = target ? { position: "absolute", ...overlayBounds } : {};
  const buttonStyle: CSSProperties = {
    position: "absolute", inset: 0, padding: 0, color: "transparent"
  };

  const readOnly = useReadOnlyContext();

  const draggableOptions: IUseDraggableAttribute = {
    prefix: instanceId, dataSet: data, attributeId: attrId
  };
  const { attributes, listeners, setNodeRef: setDragNodeRef } = useDraggableAttribute(draggableOptions);

  useOutsidePointerDown({ref: menuListRef, handler: () => onCloseRef.current?.()});

  useEffect(() => {
    dataConfig?.onAction(action => {
      if (isSetAttributeNameAction(action)) {
        data?.attributes?.map((attr) => {
          if (attr.id === attrId) {
            setLabelText(attr.name);
          }
        });
      }
    });
  }, [attribute?.name, data?.attributes, dataConfig, labelText, setLabelText, attrId]);

  const legendAriaLabel = attribute?.name
    ? `Attribute: ${attribute.name}, press Enter for options`
    : "Choose attribute, press Enter for options";

  const getButtonPart = (isOpen: boolean) => {
    return target
    ? <MenuButton
        style={buttonStyle}
        data-axis-menu-place={place}
        aria-disabled={readOnly || undefined}
      >
        {attribute?.name}
      </MenuButton>
    : (
      <MenuButton
        aria-label={legendAriaLabel}
        className={classNames(
          "graph-legend-label normal-dropdown-label simple-attribute-label",
          {"target-open": isOpen, "target-closed": !isOpen}
        )}
        aria-disabled={readOnly || undefined}
      >
        <div className={classNames("styled-button", { highlighted })}>
          <div className="symbol-title">
            { pointColor &&
              <div className="symbol-container">
                <div className="attr-symbol" style={{ backgroundColor: pointColor }}></div>
              </div>
            }
            <div className="attr-title">{ attribute?.name }</div>
          </div>
          {!readOnly &&
            <div className="caret">
              <DropdownCaretIcon />
            </div>
          }
        </div>
      </MenuButton>
    );
  };

  const getMenuButtonAndPortal = (isOpen: boolean) => (
    <>
      {getButtonPart(isOpen)}
      <Portal containerRef={portalRef}>
        <MenuList ref={menuListRef}>
          { !data &&
            <MenuItem className="inactive">
              Link Data
            </MenuItem>
          }
          { data?.attributes?.map((attr) => {
            const isCurrent = attr.id === attrId;
            const isPlottedY = isVertical(place) && yAttributesPlotted?.includes(attr.id);
            // Hidden attributes are bookkeeping, not data to plot.
            const showAttr = !attr.hidden && !isCurrent && !isPlottedY;

            return showAttr && (
              <MenuItem onClick={() => onChangeAttribute(place, data, attr.id, attrId)} key={attr.id}>
                {attr.name}
              </MenuItem>
            );
          })}
          { attribute &&
            <>
              <MenuDivider />
              { !hideRemoveOption &&
                <MenuItem onClick={() => onRemoveAttribute(place, attrId)}>
                {removeAttrItemLabel}
                </MenuItem>
              }
              <MenuItem onClick={() => onTreatAttributeAs(place, attribute?.id, treatAs)}>
                {treatAs === "categorical" && t("DG.DataDisplayMenu.treatAsCategorical")}
                {treatAs === "numeric" && t("DG.DataDisplayMenu.treatAsNumeric")}
              </MenuItem>
            </>
          }
        </MenuList>
      </Portal>
    </>
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const handleMenuOpen = () => {
    if (!readOnly) setMenuOpen(true);
  };
  const handleMenuClose = () => setMenuOpen(false);

  return (
    <div className={`axis-legend-attribute-menu ${place}`} >
      <Menu
        boundary="scrollParent"
        isOpen={menuOpen}
        onOpen={handleMenuOpen}
        onClose={handleMenuClose}
      >
        {({ onClose, isOpen }) => {
          onCloseRef.current = onClose;
          const menuButtonAndPortal = getMenuButtonAndPortal(isOpen);
          const portalContent = disableAttributeDnD
            ? <div style={overlayStyle}>
                {menuButtonAndPortal}
              </div>
            : <div ref={setDragNodeRef} style={overlayStyle} {...attributes} {...listeners}>
                {menuButtonAndPortal}
              </div>;
          return target
            ? <Portal containerRef={parentRef}>
                {portalContent}
              </Portal>
            : portalContent;
        }}
      </Menu>
    </div>
  );
};
