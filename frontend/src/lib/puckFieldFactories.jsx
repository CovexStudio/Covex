// Factory helpers so puckConfig can declare the custom Studio fields inline as
// `type: 'custom'` fields. Moved out of puckFields.jsx so that file only
// exports components (react-refresh/only-export-components); the components
// themselves stay in puckFields.jsx.
import { ColorField, IconPicker, ImageUploadField } from './puckFields.jsx';

export const colorField = (label) => ({
  type: 'custom',
  label,
  render: ({ onChange, value, field }) => <ColorField onChange={onChange} value={value} field={{ ...field, label }} />,
});

export const iconField = (label) => ({
  type: 'custom',
  label,
  render: ({ onChange, value, field }) => <IconPicker onChange={onChange} value={value} field={{ ...field, label }} />,
});

// imageField(label): an upload-only image control. There is no URL input and no placeholder
// text for one: an image on a covenant page is uploaded or absent (see puckFields.jsx).
export const imageField = (label) => ({
  type: 'custom',
  label,
  render: ({ onChange, value, field }) => <ImageUploadField onChange={onChange} value={value} field={{ ...field, label }} />,
});
