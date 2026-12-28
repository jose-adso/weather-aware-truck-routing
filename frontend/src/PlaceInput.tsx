import { useEffect, useId, useRef, useState } from "react";
import { type Place, searchPlaces } from "./api";
import { Both, both } from "./text";

type Props = { label: { es: string; en: string }; value: Place | null; onChange: (place: Place | null) => void };

export function PlaceInput({ label, value, onChange }: Props) {
  const id = useId();
  const [text, setText] = useState(value?.label ?? "");
  const [options, setOptions] = useState<Place[]>([]);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const typed = useRef(false);

  useEffect(() => {
    if (!typed.current || text.trim().length < 3) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const places = await searchPlaces(text.trim(), controller.signal);
        setOptions(places);
        setActive(0);
        setOpen(true);
        setMessage(places.length ? "" : both("No se encontraron lugares. Prueba con ciudad y estado.", "No places found. Try a city and state."));
      } catch (error) {
        if ((error as Error).name !== "AbortError") setMessage((error as Error).message);
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text]);

  function choose(place: Place) {
    typed.current = false;
    setText(place.label);
    setOptions([]);
    setOpen(false);
    onChange(place);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") setOpen(false);
    if (!open || !options.length) return;
    if (event.key === "ArrowDown") setActive((active + 1) % options.length);
    else if (event.key === "ArrowUp") setActive((active - 1 + options.length) % options.length);
    else if (event.key === "Enter") choose(options[active]);
    else return;
    event.preventDefault();
  }

  const expanded = open && options.length > 0;
  return (
    <div className="field place">
      <label htmlFor={id}><Both {...label} /></label>
      <input
        id={id}
        role="combobox"
        aria-expanded={expanded}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={expanded ? `${id}-${active}` : undefined}
        autoComplete="off"
        placeholder={both("Ciudad o dirección", "City or address")}
        value={text}
        onChange={(e) => {
          typed.current = true;
          setText(e.target.value);
          setMessage("");
          if (e.target.value.trim().length < 3) setOptions([]);
          onChange(null);
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      />
      <ul id={`${id}-list`} role="listbox" aria-label={both(label.es, label.en)} hidden={!expanded}>
        {options.map((place, i) => (
          <li
            key={place.label}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === active}
            onMouseDown={(e) => {
              e.preventDefault(); // Keep focus so blur does not close the list first.
              choose(place);
            }}
          >
            {place.label}
          </li>
        ))}
      </ul>
      {message && <p className="hint" role="status">{message}</p>}
    </div>
  );
}
