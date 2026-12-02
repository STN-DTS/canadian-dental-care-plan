{{- $crit := 0 -}}{{- $high := 0 -}}{{- $med := 0 -}}{{- $low := 0 -}}{{- $unk := 0 -}}{{- $total := 0 -}}
{{- range . -}}
  {{- range .Vulnerabilities -}}
    {{- $total = add $total 1 -}}
    {{- if eq .Severity "CRITICAL" -}}{{- $crit = add $crit 1 -}}
    {{- else if eq .Severity "HIGH" -}}{{- $high = add $high 1 -}}
    {{- else if eq .Severity "MEDIUM" -}}{{- $med = add $med 1 -}}
    {{- else if eq .Severity "LOW" -}}{{- $low = add $low 1 -}}
    {{- else -}}{{- $unk = add $unk 1 -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- if eq $total 0 -}}
No vulnerabilities found.
{{- else -}}
| Critical | High | Medium | Low | Unknown | Total |
| ---: | ---: | ---: | ---: | ---: | ---: |
| {{ $crit }} | {{ $high }} | {{ $med }} | {{ $low }} | {{ $unk }} | {{ $total }} |
{{- range . -}}
{{- if .Vulnerabilities -}}
{{- $target := .Target | replace "\r" " " | replace "\n" " " | replace "`" "'" -}}
{{- $targetType := printf "%s" .Type | replace "\r" " " | replace "\n" " " | html -}}
{{- $counts := dict "CRITICAL" 0 "HIGH" 0 "MEDIUM" 0 "LOW" 0 "UNKNOWN" 0 -}}
{{- range .Vulnerabilities -}}
  {{- $severity := default "UNKNOWN" .Severity -}}
  {{- if not (hasKey $counts $severity) -}}
    {{- $severity = "UNKNOWN" -}}
  {{- end -}}
  {{- $_ := set $counts $severity (add (get $counts $severity) 1) -}}
{{- end }}

### `{{ $target }}`{{ if $targetType }} ({{ $targetType }}){{ end }}

**Total:** {{ len .Vulnerabilities }} (
{{- $separator := "" -}}
{{- range $severity := list "CRITICAL" "HIGH" "MEDIUM" "LOW" "UNKNOWN" -}}
  {{- $count := get $counts $severity -}}
  {{- if $count -}}
    {{- printf "%s%s: %v" $separator $severity $count -}}
    {{- $separator = ", " -}}
  {{- end -}}
{{- end -}}
)

| Library | Vulnerability | Severity | Installed Version | Fixed Version | Title |
| --- | --- | --- | --- | --- | --- |
{{- range .Vulnerabilities }}
{{- $id := .VulnerabilityID | replace "|" "\\|" -}}
{{- $pkg := .PkgName | replace "\r" " " | replace "\n" " " | replace "|" "\\|" | replace "`" "'" -}}
{{- $ver := .InstalledVersion | replace "\r" " " | replace "\n" " " | replace "|" "\\|" | replace "`" "'" -}}
{{- $fix := default "-" .FixedVersion | replace "\r" " " | replace "\n" " " | replace "|" "\\|" | replace "`" "'" -}}
{{- $title := default "-" .Title | replace "\\" "\\\\" | replace "|" "\\|" | replace "`" "\\`" | replace "\r" " " | replace "\n" " " | html }}
| `{{ $pkg }}` | {{ if or (hasPrefix "https://" .PrimaryURL) (hasPrefix "http://" .PrimaryURL) }}[{{ $id }}]({{ .PrimaryURL }}){{ else }}{{ $id }}{{ end }} | {{ default "UNKNOWN" .Severity }} | `{{ $ver }}` | {{ $fix }} | {{ $title }} |
{{- end }}
{{- end -}}
{{- end -}}
{{- end }}
