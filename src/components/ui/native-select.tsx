import * as React from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "cn"

// A native <select> keeps platform pickers and keyboard behaviour; only its chrome is
// replaced so padding and the chevron match yt4l's inputs in every browser.
function NativeSelect({ className, ...props }: React.ComponentProps<"select">) {
  return (
    <span data-slot="native-select" className={cn("relative inline-flex min-w-0", className)}>
      <select
        className="h-11 w-full min-w-0 appearance-none truncate rounded-lg border border-input bg-card py-0 pl-3 pr-9 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
        {...props}
      />
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </span>
  )
}

export { NativeSelect }
