// Test stand-in for a context adapter: prints a fixed context text. These tests never build or run it.
process.stdout.write(JSON.stringify({ text: 'FIXTURE-TRAIL-CONTEXT', sources: [] }));
