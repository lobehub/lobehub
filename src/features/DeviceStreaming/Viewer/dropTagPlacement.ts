import type { StageBox, StagePoint } from './pictureGeometry';

/** Height a tag takes above its window, gap included. */
const TAG_SPACE = 36;
/** Bottom of the hint at the top of the stage; a tag above a window must stay below it. */
const HINT_BOTTOM = 48;
/** Room a tag beside the pointer needs below it before it goes above instead. */
const POINTER_TAG_ROOM = 48;

export interface TagPlacement {
  bottom?: number;
  left?: number;
  right?: number;
  top?: number;
}

/**
 * Where the drop tag goes on the stage: above the target window's top corner (inside it when that
 * would reach the hint), or beside the pointer over the desktop. On the right half it is anchored
 * by its right side and near the bottom by its bottom, so it never runs off the picture.
 */
export const dropTagPlacement = ({
  box,
  pointer,
  stage,
}: {
  box?: StageBox;
  pointer?: StagePoint;
  stage: { height: number; width: number };
}): TagPlacement | undefined => {
  if (box) {
    const top = box.top >= HINT_BOTTOM + TAG_SPACE ? box.top - TAG_SPACE + 4 : box.top + 8;
    return box.left > stage.width / 2
      ? { right: stage.width - (box.left + box.width) + 8, top }
      : { left: box.left + 8, top };
  }
  if (!pointer) return undefined;
  const horizontal =
    pointer.x > stage.width / 2
      ? { right: stage.width - pointer.x + 16 }
      : { left: pointer.x + 16 };
  const vertical =
    pointer.y > stage.height - POINTER_TAG_ROOM
      ? { bottom: stage.height - pointer.y + 16 }
      : { top: pointer.y + 16 };
  return { ...horizontal, ...vertical };
};
