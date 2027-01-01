import React, { ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { VisuallyHidden } from "@chakra-ui/react";
import { IDropdownItem } from "@concord-consortium/react-components";
import { useDropdown } from "@concord-consortium/accessibility-tools/hooks";
import classNames from "classnames";
import ArrowIcon from "../../assets/icons/arrow/arrow.svg";

import "./custom-select.scss";

export interface ICustomDropdownItem extends IDropdownItem {
  id?: string;
  itemIcon?: ReactNode;
  hideItemCheck?: boolean;
  bottomBorder?: boolean;
  /** Runs onClick without becoming the selected value, e.g. "Log Out". */
  isAction?: boolean;
}

function getItemId(item: ICustomDropdownItem) {
  return item.id || item.text.toLowerCase().replace(/\s+/g, "-");
}

interface IProps {
  className?: string;
  dataTest?: string;
  dataTestId?: string;
  items: ICustomDropdownItem[];
  isDisabled?: boolean;
  showItemChecks?: boolean; // default true for existing clients
  showItemIcons?: boolean;  // default false
  title?: string;
  titlePrefix?: string;
  titleIcon?: ReactNode;
  titleVisuallyHidden?: boolean;
  /** Id(s) of the element(s) naming this control's purpose for assistive tech, e.g. the id of a
   *  visible `<label>` for the field. On a `role="button"` element, `aria-label` REPLACES the text
   *  content as the accessible name - it does not supplement it - so an `aria-label` here would
   *  announce only the field's purpose and never the chosen value once one is picked. Passing the
   *  label's id through `aria-labelledby` instead, alongside the header's own id, concatenates the
   *  two: the field's purpose AND its current value. */
  ariaLabelledBy?: string;
  /** Shows exactly the item marked `selected`, or nothing, instead of defaulting to the first item.
   *  The caller must mark the chosen item `selected`. */
  allowNoSelection?: boolean;
  /** Any number of items can be selected. The caller marks each chosen item `selected` and toggles
   *  it in the item's `onClick`; the component keeps no selection of its own. A click, Enter or
   *  Space toggles an item and leaves the list open. The header lists every selected item. */
  multiSelect?: boolean;
}

export const CustomSelect: React.FC<IProps> = (props) => {
  const {
    className, isDisabled, items, showItemChecks, showItemIcons,
    title, titlePrefix, titleIcon, titleVisuallyHidden,
    dataTest, dataTestId, ariaLabelledBy, allowNoSelection, multiSelect,
  } = props;

  const triggerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // The header is itself part of its own accessible name (see aria-labelledby below, which
  // references this id alongside the caller's label id) - its text content is the chosen value.
  const headerId = useId();

  const [localSelected, setSelected] = useState(() =>
    items.find(item => item.selected)?.text || items.find(item => !item.isAction)?.text || ""
  );
  const selected = allowNoSelection ? (items.find(item => item.selected)?.text ?? "") : localSelected;

  // Sync selected state when items change externally
  useEffect(() => {
    const newSelected = items.find(i => i.selected);
    if (newSelected) setSelected(newSelected.text);
  }, [items]);

  const handleSelect = useCallback((_element: HTMLElement, index: number) => {
    const item = items[index];
    if (!item || item.disabled) return;
    item.onClick?.(item);
    if (!item.isAction && !multiSelect) {
      setSelected(item.text);
    }
  }, [items, multiSelect]);

  const dropdown = useDropdown({
    triggerRef,
    listRef,
    itemSelector: ".list-item",
    onSelect: handleSelect,
    disabled: isDisabled || items.length === 0,
    label: title || titlePrefix,
  });

  // Escape closes an open list and goes no further. It is caught on window, ahead of the
  // document-level listener of a tile's focus trap, which would deselect the tile, and of a React
  // Aria Popover holding the list (the WaveRunner date picker), which would close the popover.
  const isOpen = !!dropdown?.isOpen;
  const close = dropdown?.close;
  useEffect(() => {
    if (!isOpen || !close) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const focused = document.activeElement;
      if (!triggerRef.current?.contains(focused) && !listRef.current?.contains(focused)) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, close]);

  const getDataTest = (suffix?: string) => {
    return `${dataTest || "custom-select"}${suffix ? "-" + suffix : ""}`;
  };

  const getDataTestIdValue = (suffix?: string) => {
    return `${dataTestId || dataTest || "custom-select"}${suffix ? "-" + suffix : ""}`;
  };

  const isItemSelected =
    (item: ICustomDropdownItem) => multiSelect ? !!item.selected : selected === item.text;
  const selectedText = multiSelect
    ? items.filter(item => item.selected).map(item => item.text).join(", ")
    : items.find(i => i.text === selected)?.text;
  const titleText = title || selectedText;

  // useDropdown closes the list after every selection, with no option to keep it open. In
  // multiSelect mode Enter and Space toggle the focused item here, and never reach the hook.
  const hookListKeyDown = dropdown?.listProps.onKeyDown;
  const handleListKeyDown = (e: React.KeyboardEvent) => {
    if (multiSelect && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      const itemElements = Array.from(listRef.current?.querySelectorAll<HTMLElement>(".list-item") ?? []);
      const focused = itemElements.findIndex(element => element === document.activeElement);
      const index = focused >= 0 ? focused : (dropdown?.activeIndex ?? -1);
      if (index >= 0) handleSelect(itemElements[index], index);
      return;
    }
    hookListKeyDown?.(e);
  };
  const showListClass = dropdown?.isOpen ? "show-list" : "";
  const disabledClass = isDisabled || items.length === 0 ? "disabled" : "";

  const titleMarkup =
    titleVisuallyHidden
      ? <VisuallyHidden>{titlePrefix} {titleText}</VisuallyHidden>
      : titlePrefix
        ? <div className="title-container">
            <div className="title-prefix" data-test={getDataTest("title-prefix")}>{titlePrefix}</div>
            <div className="title" data-test={getDataTest("title")}>{titleText}</div>
          </div>
        : <div className="item line-clamp">{titleText}</div>;

  return (
    <div className={`custom-select ${className || ""}`}
        data-test={getDataTest()}
        data-testid={getDataTestIdValue()}>
      <div
        ref={triggerRef}
        id={headerId}
        className={`header ${showListClass} ${disabledClass}`}
        data-test={getDataTest("header")}
        data-testid={getDataTestIdValue("header")}
        aria-labelledby={ariaLabelledBy ? `${ariaLabelledBy} ${headerId}` : undefined}
        title={multiSelect ? titleText : undefined}
        {...(dropdown?.triggerProps ?? {})}
      >
        {titleIcon && <div className="title-icon">{titleIcon}</div>}
        {titleMarkup}
        <ArrowIcon className={`arrow ${showListClass} ${disabledClass}`} />
      </div>
      {(!isDisabled && items.length > 0) && (
        <div
          ref={listRef}
          className={`list ${dropdown?.isOpen ? "show" : ""}`}
          data-test={getDataTest("list")}
          data-testid={getDataTestIdValue("list")}
          {...(dropdown?.listProps ?? {})}
          // useDropdown names the list from `label`, which a caller may leave out once a value is chosen.
          {...(ariaLabelledBy ? { "aria-labelledby": ariaLabelledBy } : {})}
          onKeyDown={handleListKeyDown}
          aria-multiselectable={multiSelect ? true : undefined}
        >
          {items.map((item, i) => {
            const itemDisabledClass = item.disabled ? "disabled" : "enabled";
            const selectedClass = isItemSelected(item) ? "selected" : "";
            const itemId = getItemId(item);
            const itemProps = dropdown?.getItemProps(i) ?? {};
            const multiselectExtras = multiSelect
                  // Replace the hook's onClick, which selects and then closes the list.
                  ? { onClick: (e: React.MouseEvent<HTMLElement>) => handleSelect(e.currentTarget, i) }
                  : {};
            return (
              <div
                key={`item-${i}-${itemId}`}
                className={classNames("list-item", itemDisabledClass, selectedClass,
                  { bottomBorder: item.bottomBorder })}
                data-test={`list-item-${itemId}`}
                data-testid={`list-item-${itemId}`}
                aria-disabled={item.disabled ? true : undefined}
                {...itemProps}
                // useDropdown's getItemProps sets aria-selected on whichever item has the
                // keyboard cursor (activeIndex), not on the item the student actually chose - so
                // every option a screen reader user arrows past is announced as "selected", and
                // (see useDropdown's open effect, which looks for aria-selected="true" in the DOM
                // to decide where to focus on open) nothing carries the attribute until a key is
                // pressed, so opening the list always focuses item 0 instead of the chosen one.
                // Overriding it here, after the spread, with the real selection fixes both: screen
                // readers announce the right option, and the hook's open effect finds it and
                // focuses it instead of defaulting to the first item.
                aria-selected={isItemSelected(item) ? true : undefined}
                {...multiselectExtras}
              >
                {(showItemChecks !== false) &&
                  <div className={classNames("check", selectedClass, {
                    "hidden-item-check": item.hideItemCheck})}
                  />}
                {showItemIcons && (
                  <div className={`item-icon ${itemId}`}>
                    {item.itemIcon}
                  </div>
                )}
                <div className="item">{item.text}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
