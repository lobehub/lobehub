// Imported before anything else: a package may log while it loads, and stdout carries only answers.
console.log = console.error;
console.info = console.error;
console.debug = console.error;
