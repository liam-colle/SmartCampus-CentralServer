import { Fragment, jsxDEV as reactJsxDEV } from "react/jsx-dev-runtime";
import { translateProps } from "./translate";

export { Fragment };
export type { JSX } from "react";

export const jsxDEV: typeof reactJsxDEV = (type, props, key, isStatic, source, self) =>
  reactJsxDEV(type, typeof type === "string" || typeof type === "function" ? translateProps(props) : props, key, isStatic, source, self);
