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
{{- if .Vulnerabilities }}

### `{{ .Target }}` ({{ len .Vulnerabilities }})

| Severity | Vulnerability | Package | Installed | Fixed |
| --- | --- | --- | --- | --- |
{{- range .Vulnerabilities }}
{{- $id := .VulnerabilityID | replace "|" "\\|" -}}
{{- $pkg := .PkgName | replace "|" "\\|" | replace "`" "'" -}}
{{- $ver := .InstalledVersion | replace "|" "\\|" | replace "`" "'" -}}
{{- $fix := default "-" .FixedVersion | replace "|" "\\|" | replace "`" "'" }}
| {{ default "UNKNOWN" .Severity }} | {{ if or (hasPrefix "https://" .PrimaryURL) (hasPrefix "http://" .PrimaryURL) }}[{{ $id }}]({{ .PrimaryURL }}){{ else }}{{ $id }}{{ end }} | `{{ $pkg }}` | `{{ $ver }}` | {{ $fix }} |
{{- end }}
{{- end -}}
{{- end -}}
{{- end }}
