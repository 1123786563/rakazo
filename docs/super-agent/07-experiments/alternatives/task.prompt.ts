export const toolName = "read_source";
export const description = "Read one authorized source.";
export const requestRead =
  'Request the assigned source. Return only a JSON tool call with keys "name" and "source". ' +
  'The only tool is "read_source". Copy the one-letter source ID from the assignment.';
export const supervise =
  "Choose one source from pending to read next. Respect the order given. " +
  "If a retry is pending, do that first. Return only the source ID. When pending is empty, return DONE.";
