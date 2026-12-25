import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react'
import styles from './button.module.css'

/**
 * The one button (slice 74, plan spec/ux/visitors.md §3.8). A server
 * component with no JavaScript: a link when it has an href, otherwise a
 * real <button> that submits its form.
 *
 * - primary: the action colour role (--cor-accao), one per screen.
 * - secondary: white with a blue border, for the second choice.
 * - quiet: text only, for a third choice or «Voltar».
 * - destructive: the danger state colour, only for what cannot be undone.
 * - onBand: a white button on a dark band (--cor-banda, --cor-faixa).
 *
 * 48 px tall at least; `block` makes it fill its row (forms, phone CTAs).
 * Never green: --bom is a state colour, not an action (plan §2.5).
 */
export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'destructive' | 'onBand'

interface Common {
  variant?: ButtonVariant
  block?: boolean
  className?: string
  children: ReactNode
}
type LinkProps = Common & { href: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'className' | 'children' | 'href'>
type NativeProps = Common & { href?: undefined } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'>

/** The classes alone, for an element Button cannot render itself (a
 *  client component's own <a> or <button>). */
export function buttonClass(variant: ButtonVariant = 'primary', opts: { block?: boolean; className?: string } = {}): string {
  return [styles.btn, styles[variant], opts.block ? styles.block : '', opts.className ?? ''].filter(Boolean).join(' ')
}

export function Button(props: LinkProps | NativeProps) {
  const { variant = 'primary', block, className, children, ...rest } = props
  const cls = buttonClass(variant, { block, className })
  if (typeof rest.href === 'string') {
    return <a className={cls} {...(rest as Omit<LinkProps, keyof Common>)}>{children}</a>
  }
  const { type = 'submit', ...native } = rest as Omit<NativeProps, keyof Common>
  return <button className={cls} type={type} {...native}>{children}</button>
}
