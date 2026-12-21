import { useId, type InputHTMLAttributes } from 'react';
import type { LucideIcon } from 'lucide-react';

interface IconFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  label: string;
  icon: LucideIcon;
  onChange: (value: string) => void;
}

/** Input with a leading icon, used on the account forms. */
export function IconField({ label, icon: Icon, onChange, ...input }: IconFieldProps) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="label-eyebrow block">{label}</label>
      <div className="relative mt-2">
        <Icon className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" strokeWidth={1.5} />
        <input id={id} required onChange={(e) => onChange(e.target.value)} className="field pl-10" {...input} />
      </div>
    </div>
  );
}
