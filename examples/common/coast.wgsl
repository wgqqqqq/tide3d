fn finish_color(s: Surface, sun: f32, base: vec3f) -> vec3f {
    var rgb = base;
    // A shallow-water tint above the sea floor near the island.
    if(s.position.y<0.078 && s.color.b>s.color.r && s.color.g>0.44){
        let shore = 1.-smoothstep(3.,9.,length((s.position.xz+vec2f(0.75,0.85))*vec2f(0.87,1.)));
        let d=dot(s.position.xz,vec2f(0.5,0.866));
        let t=smoothstep(-15.,8.,d);
        rgb *= mix(vec3f(0.31,0.61,0.86),vec3f(0.60,0.94,0.97),t);
        rgb += vec3f(0.15,0.24,0.075)*shore*(0.5+sun*0.5);
    }
    if(s.position.y>7. && s.color.g>0.72 && s.color.b<0.5){ rgb=vec3f(1.,0.88,0.49); }
    return rgb;
}
