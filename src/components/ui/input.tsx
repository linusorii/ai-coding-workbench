import * as React from "react"

import { cn } from "@/lib/utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "file:text-foreground placeholder:text-ink-3 border-line h-9 w-full min-w-0 rounded-md border bg-surface-2 px-3 py-1 text-base text-ink-1 transition-colors outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
        "focus-visible:border-brand",
        "aria-invalid:border-danger",
        className
      )}
      {...props}
    />
  )
}

export { Input }
