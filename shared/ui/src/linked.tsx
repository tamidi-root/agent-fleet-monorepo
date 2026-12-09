//-- a translated text whose https:// addresses open in a new tab (shown without the https://)
const ADDRESS = /(https:\/\/[^\s]*[^\s.,;:)])/;

export function Linked({ text }: { text: string }) {
    return (
        <>
            {text.split(ADDRESS).map((part, index) =>
                index % 2 ? (
                    <a key={index} href={part} target="_blank" rel="noreferrer">
                        {part.slice("https://".length)}
                    </a>
                ) : (
                    part
                ),
            )}
        </>
    );
}
