#!/bin/sh
find apps packages \
  \( -type d \( \
      -name node_modules -o \
      -name .next -o \
      -name dist -o \
      -name build -o \
      -name coverage \
  \) -prune \) \
  -o \( -type f \( -name '*.ts' -o -name '*.tsx' \) -print \) \
  > /tmp/cpd-files.txt

pmd cpd \
  --file-list /tmp/cpd-files.txt \
  --language typescript \
  --minimum-tokens 50 \
  > cpd-report.txt
