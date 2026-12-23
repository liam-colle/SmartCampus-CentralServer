import { Fragment, jsx as reactJsx, jsxs as reactJsxs } from "react/jsx-runtime";
import { translateProps } from "./translate";

export { Fragment };
export type { JSX } from "react";

export const jsx: typeof reactJsx = (type, props, key) => reactJsx(type, typeof type === "string" || typeof type === "function" ? translateProps(props) : props, key);
export const jsxs: typeof reactJsxs = (type, props, key) => reactJsxs(type, typeof type === "string" || typeof type === "function" ? translateProps(props) : props, key);
