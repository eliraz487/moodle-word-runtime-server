export type DragItemImage = {
  no: number;
  html: string;
  infinite?: boolean;
};

export type DropZoneImage = {
  no: number;
  shape: "circle" | "rectangle" | "polygon";
  coords: string;
  choice: number;
  xleft: number;
  ytop: number;
  originalX: number;
  originalY: number;
  originalW: number;
  originalH: number;
};
