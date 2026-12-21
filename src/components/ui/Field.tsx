import { useId, type InputHTMLAttributes } from 'react';

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  label: string;
  onChange: (value: string) => void;
}

export function Field({ label, onChange, required, ...input }: FieldProps) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="label-eyebrow block">{label}{required && <span className="text-clay-500"> *</span>}</label>
      <input id={id} required={required} onChange={(e) => onChange(e.target.value)} className="field mt-2" {...input} />
    </div>
  );
}
